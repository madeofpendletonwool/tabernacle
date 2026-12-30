package main

// YouTube fallback for the practice player: when the owner's Navidrome has
// no recording of a song (or isn't set up), the song page can play along
// with a YouTube video instead, embedded with the IFrame Player API (the
// privacy-enhanced youtube-nocookie.com host). Nothing is downloaded or
// proxied: the browser plays the video straight from YouTube, and only
// after someone presses play.
//
// Finding a video:
//   - With TABERNACLE_YOUTUBE_API_KEY (YouTube Data API v3), the server
//     searches (search.list, 100 quota units) and fetches the results'
//     length, embeddability and region limits (videos.list, 1 unit), then
//     ranks them like Navidrome matches (title, artist, length) with bonuses
//     for official uploads and penalties for covers, lessons, live takes….
//     Results are cached by query for 30 days; a daily budget of searches
//     (default 90, about 9,100 of the 10,000 free units) and a per-person
//     hourly limit keep the quota safe. Searches only ever happen because
//     someone opened the player on a song: never in the background.
//   - Always (and without a key): "Find on YouTube" opens youtube.com's own
//     search in a new tab, and a pasted link (watch, youtu.be, music,
//     shorts, embed, live; an optional t= start) is checked through the
//     keyless oEmbed endpoint, which confirms the video exists and can be
//     embedded. No youtube.com page is ever scraped.
//
// The API key is only sent to googleapis.com: it is never logged, returned
// to a browser or put in an error message (see ytErr).
//
// Who sees what (song_videos is shared like song_tracks):
//   - everyone who can see a song plays its video (the song's default);
//   - people who can edit the song (and its owner) change that default, map
//     sections onto it, or say there's no video;
//   - anyone else, and editors who only want it for themselves, can pick a
//     video of their own and choose which source they prefer (Navidrome or
//     YouTube): user_song_videos, seen only by them.
//
// Precedence for the song's default source (defaultSource): a manual choice
// wins (the most recent one, when an editor picked both a recording and a
// video); then a Navidrome match; then a YouTube video found automatically.
// A person's own source preference is applied on top in the browser
// (web/src/lib/player/youtube.ts, pickSource), where it can fall back when
// the preferred source has nothing.

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"log"
	"math"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

type YouTubeConfig struct {
	APIKey string
	// Bases, overridden in tests.
	APIBase   string // https://www.googleapis.com/youtube/v3
	OEmbedURL string // https://www.youtube.com/oembed
	// Region (ISO 3166-1 alpha-2) for regionRestriction; "" = don't check.
	Region string
	// DailySearches caps search.list calls per Pacific day (100 units each).
	DailySearches int
	// UserSearchesPerHour caps one person's searches (cached answers are free).
	UserSearchesPerHour int
	// UserChecksPerHour caps one person's link checks (oEmbed).
	UserChecksPerHour int
	CacheTTL          time.Duration
	Timeout           time.Duration
}

const (
	ytSearchUnits  = 100
	ytVideosUnits  = 1
	ytDailyUnits   = 10000
	ytMaxResults   = 8
	ytAutoScore    = 0.72
	ytMinTitle     = 0.8
	ytMinArtist    = 0.6
	ytMaxQueryLen  = 200
	ytMaxTitleLen  = 300
	ytNoneRecheck  = 30 * 24 * time.Hour
	ytUnitsReserve = 300 // details lookups stop this close to the daily quota
	ytMaxStart     = 6 * 3600
)

func DefaultYouTubeConfig() YouTubeConfig {
	return YouTubeConfig{
		APIBase:             "https://www.googleapis.com/youtube/v3",
		OEmbedURL:           "https://www.youtube.com/oembed",
		Region:              "US",
		DailySearches:       90,
		UserSearchesPerHour: 20,
		UserChecksPerHour:   60,
		CacheTTL:            30 * 24 * time.Hour,
		Timeout:             10 * time.Second,
	}
}

func youtubeConfigFromEnv() YouTubeConfig {
	c := DefaultYouTubeConfig()
	c.APIKey = strings.TrimSpace(getenv("YOUTUBE_API_KEY"))
	// For testing against a stand-in API.
	if v := strings.TrimSpace(getenv("YOUTUBE_API_URL")); v != "" {
		c.APIBase = v
	}
	if v := strings.ToUpper(strings.TrimSpace(getenv("YOUTUBE_REGION"))); v != "" {
		if v == "-" || v == "NONE" {
			v = ""
		}
		c.Region = v
	}
	if n, err := strconv.Atoi(strings.TrimSpace(getenv("YOUTUBE_DAILY_SEARCHES"))); err == nil && n >= 0 {
		c.DailySearches = min(n, ytDailyUnits/ytSearchUnits)
	}
	return c
}

type YouTube struct {
	cfg   YouTubeConfig
	store *Store
	hc    *http.Client

	locks sync.Map // query → *sync.Mutex: one search per query at a time

	mu     sync.Mutex
	search map[int64][]time.Time // user → recent searches
	checks map[int64][]time.Time // user → recent link checks
}

func NewYouTube(store *Store, cfg YouTubeConfig) *YouTube {
	d := DefaultYouTubeConfig()
	if cfg.APIBase == "" {
		cfg.APIBase = d.APIBase
	}
	if cfg.OEmbedURL == "" {
		cfg.OEmbedURL = d.OEmbedURL
	}
	if cfg.Timeout <= 0 {
		cfg.Timeout = d.Timeout
	}
	if cfg.CacheTTL <= 0 {
		cfg.CacheTTL = d.CacheTTL
	}
	cfg.APIBase = strings.TrimRight(cfg.APIBase, "/")
	return &YouTube{cfg: cfg, store: store, hc: &http.Client{Timeout: cfg.Timeout},
		search: map[int64][]time.Time{}, checks: map[int64][]time.Time{}}
}

// CanSearch: an API key is set.
func (y *YouTube) CanSearch() bool { return y != nil && y.cfg.APIKey != "" }

var (
	errYTRateLimited   = errors.New("you've searched YouTube a lot in the last hour: try again later, or paste a link")
	errYTBudget        = errors.New("this server's YouTube searches are used up for today: paste a link instead")
	errYTUpstream      = errors.New("couldn't reach YouTube")
	errYTNoVideo       = userError("that YouTube video doesn't exist")
	errYTNotEmbeddable = userError("that video can't be played outside YouTube (it's private, or its owner turned embedding off)")
	errYTBadLink       = userError("that doesn't look like a YouTube link")
	errYTNoKey         = errors.New("searching YouTube isn't set up on this server")
)

// ytErr makes a client error safe to log or show: the request URL (which
// carries the API key) is dropped, and the key itself is masked should it
// turn up anywhere else.
func (y *YouTube) ytErr(err error) error {
	var ue *url.Error
	if errors.As(err, &ue) {
		err = ue.Err
	}
	if errors.Is(err, context.Canceled) {
		return context.Canceled
	}
	var ne net.Error
	if errors.As(err, &ne) && ne.Timeout() {
		return fmt.Errorf("%w: timed out", errYTUpstream)
	}
	msg := err.Error()
	if y.cfg.APIKey != "" {
		msg = strings.ReplaceAll(msg, y.cfg.APIKey, "<key>")
	}
	return fmt.Errorf("%w: %s", errYTUpstream, msg)
}

// ---- Links ----

var ytIDRE = regexp.MustCompile(`^[A-Za-z0-9_-]{11}$`)

func validVideoID(s string) bool { return ytIDRE.MatchString(s) }

// parseYouTubeURL takes a pasted link (or a bare 11-character id) and
// returns the video id and the start offset in seconds (t= / start=), if
// any. Mirrors parseYouTubeUrl in web/src/lib/player/youtube.ts.
func parseYouTubeURL(raw string) (id string, start float64, ok bool) {
	s := strings.TrimSpace(raw)
	if len(s) > 2048 {
		return "", 0, false
	}
	if validVideoID(s) {
		return s, 0, true
	}
	if !strings.Contains(s, "://") {
		if strings.HasPrefix(s, "//") {
			s = "https:" + s
		} else {
			s = "https://" + s
		}
	}
	u, err := url.Parse(s)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.User != nil {
		return "", 0, false
	}
	host := strings.ToLower(u.Hostname())
	if p := u.Port(); p != "" && p != "443" && p != "80" {
		return "", 0, false
	}
	for _, pre := range []string{"www.", "m.", "music."} {
		host = strings.TrimPrefix(host, pre)
	}
	segs := strings.Split(strings.Trim(u.EscapedPath(), "/"), "/")
	q := u.Query()
	switch host {
	case "youtu.be":
		if len(segs) >= 1 {
			id = segs[0]
		}
	case "youtube.com", "youtube-nocookie.com":
		switch {
		case len(segs) == 1 && (segs[0] == "watch" || segs[0] == "watch_videos"):
			id = q.Get("v")
		case len(segs) >= 2 && (segs[0] == "shorts" || segs[0] == "embed" || segs[0] == "live" || segs[0] == "v" || segs[0] == "e"):
			id = segs[1]
		default:
			return "", 0, false
		}
	default:
		return "", 0, false
	}
	if !validVideoID(id) {
		return "", 0, false
	}
	t := q.Get("t")
	if t == "" {
		t = q.Get("start")
	}
	if t == "" && u.Fragment != "" {
		if f, err := url.ParseQuery(u.Fragment); err == nil {
			t = f.Get("t")
		}
	}
	return id, parseYTTime(t), true
}

var ytTimeRE = regexp.MustCompile(`^(?:(\d{1,3})h)?(?:(\d{1,4})m)?(?:(\d{1,6})s?)?$`)

// parseYTTime reads "90", "90s", "1m30s", "1h2m3s" (0 for anything else).
func parseYTTime(t string) float64 {
	t = strings.ToLower(strings.TrimSpace(t))
	if t == "" {
		return 0
	}
	m := ytTimeRE.FindStringSubmatch(t)
	if m == nil {
		return 0
	}
	n := func(s string) int {
		v, _ := strconv.Atoi(s)
		return v
	}
	sec := n(m[1])*3600 + n(m[2])*60 + n(m[3])
	if sec < 0 || sec > ytMaxStart {
		return 0
	}
	return float64(sec)
}

func ytWatchURL(id string) string { return "https://www.youtube.com/watch?v=" + id }

// ytSearchURL is YouTube's own results page for a song (opened in a new tab).
func ytSearchURL(title, artist string) string {
	return "https://www.youtube.com/results?search_query=" + url.QueryEscape(ytQuery(title, artist))
}

// ytQuery: "artist title", without version notes.
func ytQuery(title, artist string) string {
	qs := searchQueries(title, artist)
	q := qs[0]
	if len([]rune(q)) > ytMaxQueryLen {
		q = string([]rune(q)[:ytMaxQueryLen])
	}
	return q
}

// ---- API calls ----

// ytVideo is one video as the API (or oEmbed) describes it; search results
// are cached in this shape.
type ytVideo struct {
	ID         string   `json:"id"`
	Title      string   `json:"title"`
	Channel    string   `json:"channel"`
	ChannelID  string   `json:"channel_id,omitempty"`
	Duration   int      `json:"duration"`
	Embeddable bool     `json:"embeddable"`
	Allowed    []string `json:"allowed,omitempty"`
	Blocked    []string `json:"blocked,omitempty"`
	Live       bool     `json:"live,omitempty"`
}

// get fetches a JSON API endpoint (the key added here, never logged).
func (y *YouTube) get(ctx context.Context, endpoint string, params url.Values, out any) error {
	params.Set("key", y.cfg.APIKey)
	req, err := http.NewRequestWithContext(ctx, "GET", y.cfg.APIBase+"/"+endpoint+"?"+params.Encode(), nil)
	if err != nil {
		return y.ytErr(err)
	}
	req.Header.Set("Accept", "application/json")
	res, err := y.hc.Do(req)
	if err != nil {
		return y.ytErr(err)
	}
	defer res.Body.Close()
	body, err := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	if err != nil {
		return y.ytErr(err)
	}
	if res.StatusCode != http.StatusOK {
		var e struct {
			Error struct {
				Errors []struct {
					Reason string `json:"reason"`
				} `json:"errors"`
			} `json:"error"`
		}
		json.Unmarshal(body, &e)
		for _, x := range e.Error.Errors {
			if x.Reason == "quotaExceeded" || x.Reason == "dailyLimitExceeded" || x.Reason == "rateLimitExceeded" {
				y.store.ytExhaust(ytDay(clock()), y.cfg.DailySearches)
				return errYTBudget
			}
		}
		return fmt.Errorf("%w: HTTP %d from the YouTube API", errYTUpstream, res.StatusCode)
	}
	if err := json.Unmarshal(body, out); err != nil {
		return fmt.Errorf("%w: unreadable answer", errYTUpstream)
	}
	return nil
}

// searchAPI runs search.list then videos.list for the results' details.
func (y *YouTube) searchAPI(ctx context.Context, q string) ([]ytVideo, error) {
	var sr struct {
		Items []struct {
			ID struct {
				VideoID string `json:"videoId"`
			} `json:"id"`
			Snippet struct {
				Title        string `json:"title"`
				ChannelTitle string `json:"channelTitle"`
				ChannelID    string `json:"channelId"`
			} `json:"snippet"`
		} `json:"items"`
	}
	err := y.get(ctx, "search", url.Values{
		"part": {"snippet"}, "type": {"video"}, "videoCategoryId": {"10"}, "videoEmbeddable": {"true"},
		"maxResults": {strconv.Itoa(ytMaxResults)}, "q": {q},
	}, &sr)
	if err != nil {
		return nil, err
	}
	var ids []string
	byID := map[string]ytVideo{}
	for _, it := range sr.Items {
		id := it.ID.VideoID
		if !validVideoID(id) || byID[id].ID != "" {
			continue
		}
		ids = append(ids, id)
		byID[id] = ytVideo{ID: id, Title: html.UnescapeString(it.Snippet.Title), Channel: html.UnescapeString(it.Snippet.ChannelTitle),
			ChannelID: it.Snippet.ChannelID, Embeddable: true}
	}
	if len(ids) > 0 {
		details, err := y.details(ctx, ids)
		if err != nil {
			return nil, err
		}
		for _, d := range details {
			if _, ok := byID[d.ID]; ok {
				byID[d.ID] = d
			}
		}
	}
	out := make([]ytVideo, 0, len(ids))
	for _, id := range ids {
		out = append(out, byID[id])
	}
	return out, nil
}

// details runs videos.list: titles, length, embeddable, region limits.
func (y *YouTube) details(ctx context.Context, ids []string) ([]ytVideo, error) {
	var vr struct {
		Items []struct {
			ID      string `json:"id"`
			Snippet struct {
				Title                string `json:"title"`
				ChannelTitle         string `json:"channelTitle"`
				ChannelID            string `json:"channelId"`
				LiveBroadcastContent string `json:"liveBroadcastContent"`
			} `json:"snippet"`
			ContentDetails struct {
				Duration          string `json:"duration"`
				RegionRestriction struct {
					Allowed []string `json:"allowed"`
					Blocked []string `json:"blocked"`
				} `json:"regionRestriction"`
			} `json:"contentDetails"`
			Status struct {
				Embeddable    bool   `json:"embeddable"`
				PrivacyStatus string `json:"privacyStatus"`
			} `json:"status"`
		} `json:"items"`
	}
	if err := y.get(ctx, "videos", url.Values{"part": {"snippet,contentDetails,status"}, "id": {strings.Join(ids, ",")}}, &vr); err != nil {
		return nil, err
	}
	y.store.ytAddUnits(ytDay(clock()), ytVideosUnits)
	out := make([]ytVideo, 0, len(vr.Items))
	for _, it := range vr.Items {
		if !validVideoID(it.ID) {
			continue
		}
		out = append(out, ytVideo{
			ID: it.ID, Title: it.Snippet.Title, Channel: it.Snippet.ChannelTitle, ChannelID: it.Snippet.ChannelID,
			Duration:   parseISODuration(it.ContentDetails.Duration),
			Embeddable: it.Status.Embeddable && it.Status.PrivacyStatus != "private",
			Allowed:    it.ContentDetails.RegionRestriction.Allowed, Blocked: it.ContentDetails.RegionRestriction.Blocked,
			Live: it.Snippet.LiveBroadcastContent != "" && it.Snippet.LiveBroadcastContent != "none",
		})
	}
	return out, nil
}

var isoDurRE = regexp.MustCompile(`^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$`)

// parseISODuration: "PT4M13S" → 253 (0 when unreadable).
func parseISODuration(s string) int {
	m := isoDurRE.FindStringSubmatch(s)
	if m == nil {
		return 0
	}
	n := func(x string) int {
		v, _ := strconv.Atoi(x)
		return v
	}
	return n(m[1])*86400 + n(m[2])*3600 + n(m[3])*60 + n(m[4])
}

// Oembed checks that a video exists and can be embedded (no key needed),
// with its title and channel. With a key, its length too (1 unit).
func (y *YouTube) Oembed(ctx context.Context, id string) (ytVideo, error) {
	if !validVideoID(id) {
		return ytVideo{}, errYTBadLink
	}
	u := y.cfg.OEmbedURL + "?" + url.Values{"url": {ytWatchURL(id)}, "format": {"json"}}.Encode()
	req, err := http.NewRequestWithContext(ctx, "GET", u, nil)
	if err != nil {
		return ytVideo{}, y.ytErr(err)
	}
	req.Header.Set("Accept", "application/json")
	res, err := y.hc.Do(req)
	if err != nil {
		return ytVideo{}, y.ytErr(err)
	}
	defer res.Body.Close()
	switch res.StatusCode {
	case http.StatusOK:
	case http.StatusUnauthorized, http.StatusForbidden:
		return ytVideo{}, errYTNotEmbeddable
	case http.StatusNotFound, http.StatusBadRequest:
		return ytVideo{}, errYTNoVideo
	default:
		return ytVideo{}, fmt.Errorf("%w: HTTP %d from oEmbed", errYTUpstream, res.StatusCode)
	}
	var o struct {
		Title      string `json:"title"`
		AuthorName string `json:"author_name"`
		Type       string `json:"type"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&o); err != nil {
		return ytVideo{}, fmt.Errorf("%w: unreadable oEmbed answer", errYTUpstream)
	}
	v := ytVideo{ID: id, Title: clip(o.Title, ytMaxTitleLen), Channel: clip(o.AuthorName, ytMaxTitleLen), Embeddable: true}
	if y.CanSearch() && y.store.ytUnitsToday() < ytDailyUnits-ytUnitsReserve {
		if d, err := y.details(ctx, []string{id}); err == nil && len(d) == 1 {
			v.Duration = d[0].Duration
			if !d[0].Embeddable {
				return ytVideo{}, errYTNotEmbeddable
			}
		}
	}
	return v, nil
}

// ---- Searching, with the cache, the budget and the rate limit ----

// ytDay is the quota day: YouTube's quota resets at midnight Pacific time.
func ytDay(t time.Time) string { return t.In(pacific).Format("2006-01-02") }

var pacific = func() *time.Location {
	if l, err := time.LoadLocation("America/Los_Angeles"); err == nil {
		return l
	}
	return time.FixedZone("PST", -8*3600) // no tz database: an hour off in summer
}()

// allow counts one hit in a sliding hour for user; false when over limit.
func (y *YouTube) allow(m map[int64][]time.Time, user int64, limit int) bool {
	if limit <= 0 {
		return true
	}
	y.mu.Lock()
	defer y.mu.Unlock()
	t := clock()
	hits := m[user][:0]
	for _, h := range m[user] {
		if t.Sub(h) < time.Hour {
			hits = append(hits, h)
		}
	}
	if len(hits) >= limit {
		m[user] = hits
		return false
	}
	m[user] = append(hits, t)
	if len(m) > 10000 {
		clear(m)
	}
	return true
}

func (y *YouTube) allowCheck(user int64) bool {
	return y.allow(y.checks, user, y.cfg.UserChecksPerHour)
}

// Search returns the videos for a query: from the cache when it's fresh,
// else from the API (counted against the budget and the person's limit).
func (y *YouTube) Search(ctx context.Context, user int64, q string) ([]ytVideo, error) {
	if !y.CanSearch() {
		return nil, errYTNoKey
	}
	q = strings.Join(strings.Fields(strings.ToLower(q)), " ")
	if q == "" {
		return []ytVideo{}, nil
	}
	if v, ok := y.store.ytCached(q, y.cfg.CacheTTL); ok {
		return v, nil
	}
	l, _ := y.locks.LoadOrStore(q, &sync.Mutex{})
	mu := l.(*sync.Mutex)
	mu.Lock()
	defer mu.Unlock()
	if v, ok := y.store.ytCached(q, y.cfg.CacheTTL); ok {
		return v, nil
	}
	if !y.allow(y.search, user, y.cfg.UserSearchesPerHour) {
		return nil, errYTRateLimited
	}
	day := ytDay(clock())
	if !y.store.ytReserve(day, y.cfg.DailySearches) {
		return nil, errYTBudget
	}
	vids, err := y.searchAPI(ctx, q)
	if err != nil {
		return nil, err
	}
	n, _ := y.store.ytUsage(day)
	log.Printf("youtube: searched (%d of %d today)", n, y.cfg.DailySearches)
	y.store.ytSaveCache(q, vids)
	return vids, nil
}

// ---- Ranking ----

type videoCandidate struct {
	ID       string   `json:"id"`
	Title    string   `json:"title"`
	Channel  string   `json:"channel"`
	Duration int      `json:"duration"`
	Score    float64  `json:"score"`
	Reasons  []string `json:"reasons"`
	// For the auto-accept rule.
	titleSim, artistSim float64
}

func (c videoCandidate) Reason() string { return strings.Join(c.Reasons, " · ") }

// Words that mark a video as something other than the song as recorded,
// with their penalty; none applies when the song's own title has the word.
var ytPenalties = []struct {
	re      *regexp.Regexp
	penalty float64
	label   string
}{
	{regexp.MustCompile(`(?i)\b(cover|covered by|covers)\b`), 0.3, "Cover"},
	{regexp.MustCompile(`(?i)\b(lesson|tutorial|how to play|guitar lesson|chords lesson|tab)\b`), 0.35, "Lesson"},
	{regexp.MustCompile(`(?i)\b(karaoke|sing ?along|backing track|instrumental)\b`), 0.3, "Karaoke"},
	{regexp.MustCompile(`(?i)\breact(ion|s|ing)?\b`), 0.35, "Reaction"},
	{regexp.MustCompile(`(?i)\b(live|concert|in concert|festival|tour)\b`), 0.25, "Live"},
	{regexp.MustCompile(`(?i)\b(remix|sped up|slowed|nightcore|8d|reverb|bass boosted|mashup|1 hour|loop)\b`), 0.25, "Remix"},
	{regexp.MustCompile(`(?i)\b(acoustic|unplugged|piano version|demo|rehearsal)\b`), 0.15, "Other version"},
}

var (
	ytOfficialAudioRE = regexp.MustCompile(`(?i)\bofficial\s+(hd\s+)?audio\b|\(audio\)|\[audio\]`)
	ytOfficialVideoRE = regexp.MustCompile(`(?i)\bofficial\s+(hd\s+|4k\s+)?(music\s+)?video\b|\bofficial\s+mv\b`)
	ytTopicRE         = regexp.MustCompile(`(?i)\s+-\s+topic$`)
	ytVevoRE          = regexp.MustCompile(`(?i)vevo$`)
	ytTitleSplitRE    = regexp.MustCompile(`\s+[-–—|]\s+`)
	ytChannelNoiseRE  = regexp.MustCompile(`(?i)(\s+-\s+topic|vevo|\s*official|\s*music|\s*tv|\s*band)$`)
)

func lengthLabel(diff float64) string {
	return fmt.Sprintf("%d:%02d off", int(diff)/60, int(diff)%60)
}

// scoreVideo rates a result for a song: title (0.5), artist (0.3, against
// the channel or the "Artist - Title" prefix) and length (0.2), plus a
// bonus for official uploads ("Artist - Topic" channels carry the
// release itself) and penalties for covers, lessons, live takes….
func scoreVideo(title, artist string, duration int, v ytVideo) videoCandidate {
	want := normTrackTitle(title)
	parts := ytTitleSplitRE.Split(v.Title, 3)
	ts := math.Max(similarity(want, normTrackTitle(v.Title)), similarity(normName(title), normName(v.Title)))
	var prefix string
	if len(parts) >= 2 {
		prefix = parts[0]
		for _, p := range parts[1:] {
			ts = math.Max(ts, similarity(want, normTrackTitle(p)))
		}
		// "Title - Artist" happens too.
		ts = math.Max(ts, similarity(want, normTrackTitle(parts[0])))
	}
	if nt, nv := normName(title), normName(v.Title); ts < 0.9 && nt != "" && strings.Contains(" "+nv+" ", " "+nt+" ") {
		ts = math.Max(ts, 0.9) // the title, with something else around it
	}
	channel := ytChannelNoiseRE.ReplaceAllString(strings.TrimSpace(v.Channel), "")
	channel = ytChannelNoiseRE.ReplaceAllString(channel, "")
	as := 0.0
	if strings.TrimSpace(artist) == "" {
		as = 0.5
	} else {
		for _, c := range []string{v.Channel, channel, prefix} {
			if strings.TrimSpace(c) != "" {
				as = math.Max(as, artistSimilarity(artist, c))
			}
		}
		if parts := ytTitleSplitRE.Split(v.Title, 3); len(parts) >= 2 {
			as = math.Max(as, artistSimilarity(artist, parts[len(parts)-1]))
		}
	}
	ds := 0.5
	var reasons []string
	topic := ytTopicRE.MatchString(strings.TrimSpace(v.Channel))
	switch {
	case topic:
		reasons = append(reasons, "Official audio")
	case ytOfficialAudioRE.MatchString(v.Title):
		reasons = append(reasons, "Official audio")
	case ytOfficialVideoRE.MatchString(v.Title):
		reasons = append(reasons, "Official video")
	case ytVevoRE.MatchString(strings.TrimSpace(v.Channel)):
		reasons = append(reasons, "Official channel")
	}
	if duration > 0 && v.Duration > 0 {
		diff := math.Abs(float64(v.Duration - duration))
		tol := math.Max(30, 0.2*float64(duration))
		switch {
		case diff <= 4:
			ds = 1
			reasons = append(reasons, "Length matches")
		case diff >= tol:
			ds = 0
			reasons = append(reasons, "Length "+lengthLabel(diff))
		default:
			ds = 1 - (diff-4)/(tol-4)
			if diff <= 12 {
				reasons = append(reasons, "Length close")
			}
		}
	}
	score := 0.5*ts + 0.3*as + 0.2*ds
	switch {
	case topic:
		score += 0.12
	case len(reasons) > 0 && reasons[0] == "Official audio":
		score += 0.1
	case len(reasons) > 0 && reasons[0] == "Official video":
		score += 0.07
	case len(reasons) > 0 && reasons[0] == "Official channel":
		score += 0.05
	}
	var flags []string
	for _, p := range ytPenalties {
		inVideo, inSong := p.re.MatchString(v.Title), p.re.MatchString(title)
		switch {
		case inVideo && !inSong:
			score -= p.penalty
			flags = append(flags, p.label)
		case inSong && !inVideo:
			score -= 0.15 // the song is a live take (a cover…) and this isn't
		}
	}
	reasons = append(flags, reasons...)
	if duration > 0 && v.Duration > 0 && math.Abs(float64(v.Duration-duration)) > math.Max(60, 0.4*float64(duration)) {
		score -= 0.2 // a different recording (an extended version, a compilation)
	}
	if ts >= 0.95 && len(reasons) == 0 {
		reasons = append(reasons, "Title matches")
	}
	if len(reasons) > 3 {
		reasons = reasons[:3]
	}
	if reasons == nil {
		reasons = []string{}
	}
	return videoCandidate{ID: v.ID, Title: v.Title, Channel: v.Channel, Duration: v.Duration,
		Score: math.Round(math.Max(0, score)*1000) / 1000, Reasons: reasons, titleSim: ts, artistSim: as}
}

// playable: embeddable, not a live stream, and not blocked in region.
func playable(v ytVideo, region string) bool {
	if !v.Embeddable || v.Live || !validVideoID(v.ID) {
		return false
	}
	if region == "" {
		return true
	}
	for _, b := range v.Blocked {
		if strings.EqualFold(b, region) {
			return false
		}
	}
	if len(v.Allowed) > 0 {
		for _, a := range v.Allowed {
			if strings.EqualFold(a, region) {
				return true
			}
		}
		return false
	}
	return true
}

// rankVideos scores and orders results, best first, leaving out videos
// that can't play here.
func rankVideos(title, artist string, duration int, vids []ytVideo, region string) []videoCandidate {
	seen := map[string]bool{}
	out := []videoCandidate{}
	for _, v := range vids {
		if seen[v.ID] || !playable(v, region) {
			continue
		}
		seen[v.ID] = true
		out = append(out, scoreVideo(title, artist, duration, v))
	}
	sort.SliceStable(out, func(i, j int) bool {
		if math.Abs(out[i].Score-out[j].Score) > 0.0005 {
			return out[i].Score > out[j].Score
		}
		if duration > 0 {
			di, dj := math.Abs(float64(out[i].Duration-duration)), math.Abs(float64(out[j].Duration-duration))
			if di != dj {
				return di < dj
			}
		}
		return false
	})
	return out
}

// pickVideo: the best candidate when it's confident enough to use unasked.
func pickVideo(ranked []videoCandidate) *videoCandidate {
	if len(ranked) == 0 {
		return nil
	}
	b := ranked[0]
	if b.Score >= ytAutoScore && b.titleSim >= ytMinTitle && b.artistSim >= ytMinArtist {
		return &b
	}
	return nil
}

// ---- Store ----

type SongVideo struct {
	SongID     int64
	VideoID    string
	Title      string
	Channel    string
	Duration   int
	Start      float64
	Score      float64
	Reason     string
	ChosenBy   string
	ChosenUser int64 // 0 = automatic (or the person was deleted)
	Sections   []SectionMark
	CheckedAt  string
}

// UserVideo is one person's own choice for a song.
type UserVideo struct {
	Source   string // '' | navidrome | youtube
	VideoID  string
	Title    string
	Channel  string
	Duration int
	Start    float64
}

const videoCols = `song_id, video_id, title, channel, duration, start_sec, score, reason, chosen_by, chosen_user, sections, checked_at`

func scanVideo(row scanner) (SongVideo, error) {
	var v SongVideo
	var sections string
	var cu sql.NullInt64
	err := row.Scan(&v.SongID, &v.VideoID, &v.Title, &v.Channel, &v.Duration, &v.Start, &v.Score, &v.Reason, &v.ChosenBy, &cu, &sections, &v.CheckedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return v, ErrNotFound
	}
	v.ChosenUser = cu.Int64
	v.Sections = []SectionMark{}
	json.Unmarshal([]byte(sections), &v.Sections)
	return v, err
}

func (s *Store) songVideo(songID int64) (SongVideo, error) {
	return scanVideo(s.db.QueryRow("SELECT "+videoCols+" FROM song_videos WHERE song_id = ?", songID))
}

// saveVideo writes the song's video. An automatic one never replaces an
// editor's choice; section marks stay only while the video stays the same.
func (s *Store) saveVideo(v SongVideo) error {
	if v.Sections == nil {
		v.Sections = []SectionMark{}
	}
	secs, _ := json.Marshal(v.Sections)
	var cu any
	if v.ChosenUser > 0 {
		cu = v.ChosenUser
	}
	q := `INSERT INTO song_videos (` + videoCols + `) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (song_id) DO UPDATE SET video_id = excluded.video_id, title = excluded.title, channel = excluded.channel,
			duration = excluded.duration, start_sec = excluded.start_sec, score = excluded.score, reason = excluded.reason,
			chosen_by = excluded.chosen_by, chosen_user = excluded.chosen_user,
			sections = CASE WHEN song_videos.video_id = excluded.video_id AND excluded.video_id != '' THEN song_videos.sections ELSE excluded.sections END,
			checked_at = excluded.checked_at`
	if v.ChosenBy == "auto" {
		q += ` WHERE song_videos.chosen_by = 'auto'`
	}
	_, err := s.db.Exec(q, v.SongID, v.VideoID, v.Title, v.Channel, v.Duration, v.Start, v.Score, v.Reason, v.ChosenBy, cu, string(secs), v.CheckedAt)
	return err
}

func (s *Store) saveVideoSections(songID int64, marks []SectionMark) error {
	secs, _ := json.Marshal(marks)
	res, err := s.db.Exec("UPDATE song_videos SET sections = ? WHERE song_id = ? AND video_id != ''", string(secs), songID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return userError("this song has no video to map sections onto")
	}
	return nil
}

// forgetAutoVideo drops an automatic match (the song was renamed).
func (s *Store) forgetAutoVideo(songID int64) error {
	_, err := s.db.Exec("DELETE FROM song_videos WHERE song_id = ? AND chosen_by = 'auto'", songID)
	return err
}

func (s *Store) userVideo(user, songID int64) (UserVideo, bool) {
	var u UserVideo
	err := s.db.QueryRow(`SELECT source, video_id, title, channel, duration, start_sec FROM user_song_videos WHERE user_id = ? AND song_id = ?`,
		user, songID).Scan(&u.Source, &u.VideoID, &u.Title, &u.Channel, &u.Duration, &u.Start)
	return u, err == nil
}

// saveUserVideo stores one person's choice; an empty one is removed.
func (s *Store) saveUserVideo(user, songID int64, u UserVideo) error {
	if u.Source == "" && u.VideoID == "" {
		_, err := s.db.Exec("DELETE FROM user_song_videos WHERE user_id = ? AND song_id = ?", user, songID)
		return err
	}
	_, err := s.db.Exec(`INSERT INTO user_song_videos (user_id, song_id, source, video_id, title, channel, duration, start_sec, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (user_id, song_id) DO UPDATE SET source = excluded.source, video_id = excluded.video_id, title = excluded.title,
			channel = excluded.channel, duration = excluded.duration, start_sec = excluded.start_sec, updated_at = excluded.updated_at`,
		user, songID, u.Source, u.VideoID, u.Title, u.Channel, u.Duration, u.Start, now())
	return err
}

// namesakeVideo: a video an editor picked for another copy of the same song.
func (s *Store) namesakeVideo(songID int64, src trackSource) (SongVideo, bool) {
	v, err := scanVideo(s.db.QueryRow(`SELECT `+prefixCols("v.", videoCols)+` FROM song_videos v JOIN songs s ON s.id = v.song_id
		WHERE v.song_id != @id AND v.chosen_by = 'user' AND v.video_id != ''
		AND LOWER(TRIM(s.title)) = LOWER(TRIM(@title)) AND LOWER(TRIM(s.artist)) = LOWER(TRIM(@artist))
		ORDER BY v.checked_at DESC LIMIT 1`,
		sql.Named("id", songID), sql.Named("title", src.Title), sql.Named("artist", src.Artist)))
	return v, err == nil
}

func (s *Store) ytCached(q string, ttl time.Duration) ([]ytVideo, bool) {
	var res, at string
	if err := s.db.QueryRow("SELECT results, searched_at FROM youtube_searches WHERE query = ?", q).Scan(&res, &at); err != nil {
		return nil, false
	}
	t, err := time.Parse(time.RFC3339, at)
	if err != nil || clock().Sub(t) >= ttl {
		return nil, false
	}
	var v []ytVideo
	if json.Unmarshal([]byte(res), &v) != nil {
		return nil, false
	}
	if v == nil {
		v = []ytVideo{}
	}
	return v, true
}

func (s *Store) ytSaveCache(q string, v []ytVideo) {
	b, _ := json.Marshal(v)
	s.db.Exec(`INSERT INTO youtube_searches (query, results, searched_at) VALUES (?, ?, ?)
		ON CONFLICT (query) DO UPDATE SET results = excluded.results, searched_at = excluded.searched_at`, q, string(b), now())
	// Old entries go now and then.
	s.db.Exec("DELETE FROM youtube_searches WHERE searched_at < ?", clock().Add(-90*24*time.Hour).UTC().Format(time.RFC3339))
}

// ytReserve counts one search against the day's budget; false when it's
// used up (nothing counted then).
func (s *Store) ytReserve(day string, budget int) bool {
	if budget <= 0 {
		return false
	}
	res, err := s.db.Exec(`INSERT INTO youtube_usage (day, searches, units) VALUES (?, 1, ?)
		ON CONFLICT (day) DO UPDATE SET searches = searches + 1, units = units + excluded.units WHERE searches < ?`,
		day, ytSearchUnits, budget)
	if err != nil {
		return false
	}
	n, _ := res.RowsAffected()
	return n > 0
}

func (s *Store) ytAddUnits(day string, units int) {
	s.db.Exec(`INSERT INTO youtube_usage (day, searches, units) VALUES (?, 0, ?)
		ON CONFLICT (day) DO UPDATE SET units = units + excluded.units`, day, units)
}

// ytExhaust: YouTube said the quota is gone; no more searches today.
func (s *Store) ytExhaust(day string, budget int) {
	s.db.Exec(`INSERT INTO youtube_usage (day, searches, units) VALUES (?, ?, ?)
		ON CONFLICT (day) DO UPDATE SET searches = MAX(searches, excluded.searches), units = MAX(units, excluded.units)`,
		day, budget, ytDailyUnits)
}

func (s *Store) ytUsage(day string) (searches, units int) {
	s.db.QueryRow("SELECT searches, units FROM youtube_usage WHERE day = ?", day).Scan(&searches, &units)
	return
}

func (s *Store) ytUnitsToday() int {
	_, u := s.ytUsage(ytDay(clock()))
	return u
}

// ---- Precedence ----

// defaultSource is where a song plays from for someone without a
// preference of their own: "navidrome", "youtube" or "" (nothing yet).
// nav is nil when Navidrome is off.
func defaultSource(nav *SongTrack, vid *SongVideo) string {
	hasNav := nav != nil && nav.TrackID != ""
	hasVid := vid != nil && vid.VideoID != ""
	switch {
	case hasVid && vid.ChosenBy == "user" && (!hasNav || nav.ChosenBy != "user" || vid.CheckedAt >= nav.CheckedAt):
		return "youtube" // picked by hand (the later of two hand-picked choices)
	case hasNav:
		return "navidrome"
	case hasVid:
		return "youtube"
	}
	return ""
}

// ---- Matching ----

func (m *Media) videoLock(id int64) *sync.Mutex {
	l, _ := m.vlocks.LoadOrStore(id, &sync.Mutex{})
	return l.(*sync.Mutex)
}

// videoStale: an automatic "nothing found" that's due another search.
func videoStale(v SongVideo) bool {
	if v.ChosenBy == "user" || v.VideoID != "" {
		return false
	}
	at, err := time.Parse(time.RFC3339, v.CheckedAt)
	return err != nil || clock().Sub(at) >= ytNoneRecheck
}

// ensureVideo finds the song's video when it has none yet: an editor's
// pick for a copy of the same song, else (with a key) a search. Only ever
// called because someone opened the player.
func (m *Media) ensureVideo(ctx context.Context, user, songID int64) (SongVideo, error) {
	v, err := m.store.songVideo(songID)
	if err == nil && !videoStale(v) {
		return v, nil
	}
	if err != nil && !errors.Is(err, ErrNotFound) {
		return v, err
	}
	l := m.videoLock(songID)
	l.Lock()
	defer l.Unlock()
	if v2, err := m.store.songVideo(songID); err == nil && !videoStale(v2) {
		return v2, nil
	}
	src, err := m.store.trackSource(songID)
	if err != nil {
		return v, err
	}
	row := SongVideo{SongID: songID, ChosenBy: "auto", CheckedAt: now()}
	if n, ok := m.store.namesakeVideo(songID, src); ok {
		row.VideoID, row.Title, row.Channel, row.Duration, row.Start, row.Score = n.VideoID, n.Title, n.Channel, n.Duration, n.Start, n.Score
		row.Reason = "Picked for another copy of this song"
	} else {
		if !m.yt.CanSearch() {
			return v, ErrNotFound
		}
		vids, err := m.yt.Search(ctx, user, ytQuery(src.Title, src.Artist))
		if err != nil {
			return v, err
		}
		ranked := rankVideos(src.Title, src.Artist, src.Duration, vids, m.yt.cfg.Region)
		if b := pickVideo(ranked); b != nil {
			row.VideoID, row.Title, row.Channel, row.Duration, row.Score, row.Reason = b.ID, b.Title, b.Channel, b.Duration, b.Score, b.Reason()
		} else if len(ranked) > 0 {
			row.Score = ranked[0].Score
		}
	}
	if err := m.store.saveVideo(row); err != nil {
		return row, err
	}
	return m.store.songVideo(songID)
}

// ---- HTTP ----

func (a *API) registerYouTube(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/songs/{id}/video", a.getVideo)
	mux.HandleFunc("POST /api/songs/{id}/video/find", a.findVideo)
	mux.HandleFunc("GET /api/songs/{id}/video/candidates", a.videoCandidates)
	mux.HandleFunc("PUT /api/songs/{id}/video", a.putVideo)
	mux.HandleFunc("DELETE /api/songs/{id}/video/me", a.deleteMyVideo)
	mux.HandleFunc("PUT /api/songs/{id}/video/source", a.putVideoSource)
	mux.HandleFunc("PUT /api/songs/{id}/video/sections", a.putVideoSections)
	mux.HandleFunc("POST /api/youtube/check", a.checkVideoLink)
}

type videoInfo struct {
	ID       string  `json:"id"`
	Title    string  `json:"title"`
	Channel  string  `json:"channel"`
	Duration int     `json:"duration"`
	Start    float64 `json:"start"`
}

type videoResponse struct {
	// The server can search YouTube (an API key is set).
	Search bool `json:"search"`
	// matched: a video to play; none: the song's search found nothing (or an
	// editor said there's no video); unsearched: nobody has looked yet.
	Status string `json:"status"`
	// What this person plays: their own pick, else the song's.
	Video *videoInfo `json:"video"`
	// The song's own video (everyone's), and how it was chosen.
	SongVideo *videoInfo `json:"song_video"`
	ChosenBy  string     `json:"chosen_by"`
	Reason    string     `json:"reason"`
	// Video is this person's own pick.
	Personal bool `json:"personal"`
	// Section starts on the song's video ([] when playing a personal pick).
	Sections []SectionMark `json:"sections"`
	// This person's preferred source ('' = the song's default), and the default.
	SourcePref    string `json:"source_pref"`
	DefaultSource string `json:"default_source"`
	CanEdit       bool   `json:"can_edit"`
	// youtube.com's search page for this song.
	SearchURL string `json:"search_url"`
}

func (a *API) videoState(user, songID int64, access string) (videoResponse, error) {
	src, err := a.store.trackSource(songID)
	if err != nil {
		return videoResponse{}, err
	}
	r := videoResponse{Search: a.media.yt.CanSearch(), Status: "unsearched", Sections: []SectionMark{},
		CanEdit: access == AccessOwner || access == AccessEdit, SearchURL: ytSearchURL(src.Title, src.Artist)}
	var vid *SongVideo
	if v, err := a.store.songVideo(songID); err == nil {
		vid = &v
		r.ChosenBy = v.ChosenBy
		r.Status = "none"
		if v.VideoID != "" {
			r.Status = "matched"
			r.SongVideo = &videoInfo{ID: v.VideoID, Title: v.Title, Channel: v.Channel, Duration: v.Duration, Start: v.Start}
			r.Video = r.SongVideo
			r.Reason = v.Reason
			r.Sections = v.Sections
		} else if videoStale(v) {
			r.Status = "unsearched"
		}
	} else if !errors.Is(err, ErrNotFound) {
		return r, err
	}
	var nav *SongTrack
	if a.media.Enabled() {
		if t, err := a.store.songTrack(songID); err == nil {
			nav = &t
		}
	}
	r.DefaultSource = defaultSource(nav, vid)
	if u, ok := a.store.userVideo(user, songID); ok {
		r.SourcePref = u.Source
		if u.VideoID != "" && (r.SongVideo == nil || u.VideoID != r.SongVideo.ID || u.Start != r.SongVideo.Start) {
			r.Video = &videoInfo{ID: u.VideoID, Title: u.Title, Channel: u.Channel, Duration: u.Duration, Start: u.Start}
			r.Personal = true
			r.Status = "matched"
			if r.SongVideo == nil || u.VideoID != r.SongVideo.ID {
				r.Sections = []SectionMark{}
			}
		}
	}
	return r, nil
}

// videoSong checks view access (404 otherwise).
func (a *API) videoSong(w http.ResponseWriter, r *http.Request) (int64, string, bool) {
	id, ok := pathID(w, r)
	if !ok {
		return 0, "", false
	}
	access, err := a.store.songAccess(uid(r), id)
	if err != nil {
		a.fail(w, err)
		return 0, "", false
	}
	return id, access, true
}

func canEditAccess(access string) bool { return access == AccessOwner || access == AccessEdit }

func (a *API) writeVideoState(w http.ResponseWriter, r *http.Request, id int64, access string) {
	st, err := a.videoState(uid(r), id, access)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, st)
}

func (a *API) getVideo(w http.ResponseWriter, r *http.Request) {
	id, access, ok := a.videoSong(w, r)
	if !ok {
		return
	}
	a.writeVideoState(w, r, id, access)
}

// ytFail answers a YouTube error.
func (a *API) ytFail(w http.ResponseWriter, r *http.Request, err error) {
	var ue userError
	switch {
	case errors.As(err, &ue):
		writeErr(w, http.StatusBadRequest, err.Error())
	case errors.Is(err, errYTRateLimited), errors.Is(err, errYTBudget):
		writeErr(w, http.StatusTooManyRequests, err.Error())
	case errors.Is(err, errYTNoKey):
		writeErr(w, http.StatusNotFound, err.Error())
	case errors.Is(err, ErrNotFound):
		a.fail(w, err)
	default:
		if r.Context().Err() == nil {
			log.Printf("youtube: %v", a.media.yt.ytErr(err))
		}
		// Not a 502: the app takes those to mean the server itself is unreachable.
		writeErr(w, http.StatusFailedDependency, "couldn't reach YouTube")
	}
}

// findVideo: the player was opened on a song with nothing to play; look for
// a video now (with a key; without one this just answers the state).
func (a *API) findVideo(w http.ResponseWriter, r *http.Request) {
	id, access, ok := a.videoSong(w, r)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	if _, err := a.media.ensureVideo(ctx, uid(r), id); err != nil && !errors.Is(err, ErrNotFound) {
		// Out of searches or YouTube down: say so, but the state still helps.
		if errors.Is(err, errYTRateLimited) || errors.Is(err, errYTBudget) {
			a.ytFail(w, r, err)
			return
		}
		if r.Context().Err() == nil {
			log.Printf("youtube: song %d: %v", id, a.media.yt.ytErr(err))
		}
	}
	a.writeVideoState(w, r, id, access)
}

func (a *API) videoCandidates(w http.ResponseWriter, r *http.Request) {
	id, _, ok := a.videoSong(w, r)
	if !ok {
		return
	}
	if !a.media.yt.CanSearch() {
		writeJSON(w, http.StatusOK, map[string]any{"search": false, "candidates": []videoCandidate{}})
		return
	}
	src, err := a.store.trackSource(id)
	if err != nil {
		a.fail(w, err)
		return
	}
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if len([]rune(q)) > ytMaxQueryLen {
		q = string([]rune(q)[:ytMaxQueryLen])
	}
	if q == "" {
		q = ytQuery(src.Title, src.Artist)
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	vids, err := a.media.yt.Search(ctx, uid(r), q)
	if err != nil {
		a.ytFail(w, r, err)
		return
	}
	ranked := rankVideos(src.Title, src.Artist, src.Duration, vids, a.media.yt.cfg.Region)
	writeJSON(w, http.StatusOK, map[string]any{"search": true, "candidates": ranked})
}

// resolveVideo turns a link or id into a checked video (oEmbed).
func (a *API) resolveVideo(ctx context.Context, user int64, link, vid string, start *float64) (ytVideo, float64, error) {
	var id string
	var st float64
	var ok bool
	switch {
	case strings.TrimSpace(link) != "":
		id, st, ok = parseYouTubeURL(link)
	default:
		id, ok = vid, validVideoID(vid)
	}
	if !ok {
		return ytVideo{}, 0, errYTBadLink
	}
	if start != nil {
		if math.IsNaN(*start) || *start < 0 || *start > ytMaxStart {
			return ytVideo{}, 0, userError("the start time must be within the video")
		}
		st = math.Round(*start*10) / 10
	}
	if !a.media.yt.allowCheck(user) {
		return ytVideo{}, 0, errYTRateLimited
	}
	v, err := a.media.yt.Oembed(ctx, id)
	return v, st, err
}

func (a *API) checkVideoLink(w http.ResponseWriter, r *http.Request) {
	var p struct {
		URL string `json:"url"`
	}
	if !decode(w, r, &p) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
	defer cancel()
	v, st, err := a.resolveVideo(ctx, uid(r), p.URL, "", nil)
	if err != nil {
		a.ytFail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"video": videoInfo{ID: v.ID, Title: v.Title, Channel: v.Channel, Duration: v.Duration, Start: st}})
}

// putVideo chooses a video: for the song (editors) or for oneself; or, for
// the song, goes back to automatic or says there's no video.
func (a *API) putVideo(w http.ResponseWriter, r *http.Request) {
	id, access, ok := a.videoSong(w, r)
	if !ok {
		return
	}
	var p struct {
		URL     string   `json:"url"`
		VideoID string   `json:"video_id"`
		Start   *float64 `json:"start"`
		For     string   `json:"for"` // song (default) | me
		Auto    bool     `json:"auto"`
		None    bool     `json:"none"`
	}
	if !decode(w, r, &p) {
		return
	}
	forSong := p.For != "me"
	if p.For != "" && p.For != "me" && p.For != "song" {
		writeErr(w, http.StatusBadRequest, `"for" is song or me`)
		return
	}
	if forSong && !canEditAccess(access) {
		writeErr(w, http.StatusForbidden, "only people who can edit this song can change its video: pick one just for you instead")
		return
	}
	if forSong && (p.Auto || p.None) {
		var err error
		if p.Auto {
			_, err = a.store.db.Exec("DELETE FROM song_videos WHERE song_id = ?", id)
		} else {
			err = a.store.saveVideo(SongVideo{SongID: id, ChosenBy: "user", ChosenUser: uid(r), CheckedAt: now()})
		}
		if err != nil {
			a.fail(w, err)
			return
		}
		a.writeVideoState(w, r, id, access)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	v, st, err := a.resolveVideo(ctx, uid(r), p.URL, p.VideoID, p.Start)
	if err != nil {
		a.ytFail(w, r, err)
		return
	}
	src, err := a.store.trackSource(id)
	if err != nil {
		a.fail(w, err)
		return
	}
	if v.Duration == 0 {
		// The length from an earlier search, if this video was in one.
		if c, ok := a.store.ytCached(ytQuery(src.Title, src.Artist), 365*24*time.Hour); ok {
			for _, x := range c {
				if x.ID == v.ID {
					v.Duration = x.Duration
				}
			}
		}
	}
	if forSong {
		c := scoreVideo(src.Title, src.Artist, src.Duration, v)
		row := SongVideo{SongID: id, VideoID: v.ID, Title: v.Title, Channel: v.Channel, Duration: v.Duration, Start: st,
			Score: c.Score, Reason: "Picked by hand", ChosenBy: "user", ChosenUser: uid(r), CheckedAt: now()}
		if err := a.store.saveVideo(row); err != nil {
			a.fail(w, err)
			return
		}
		// The editor's own pick for this song is now everyone's.
		if u, ok := a.store.userVideo(uid(r), id); ok && u.VideoID != "" {
			u.VideoID, u.Title, u.Channel, u.Duration, u.Start = "", "", "", 0, 0
			a.store.saveUserVideo(uid(r), id, u)
		}
	} else {
		u, _ := a.store.userVideo(uid(r), id)
		u.VideoID, u.Title, u.Channel, u.Duration, u.Start = v.ID, v.Title, v.Channel, v.Duration, st
		if u.Source == "" {
			u.Source = "youtube"
		}
		if err := a.store.saveUserVideo(uid(r), id, u); err != nil {
			a.fail(w, err)
			return
		}
	}
	a.writeVideoState(w, r, id, access)
}

// deleteMyVideo drops one's own pick (back to the song's video).
func (a *API) deleteMyVideo(w http.ResponseWriter, r *http.Request) {
	id, access, ok := a.videoSong(w, r)
	if !ok {
		return
	}
	u, _ := a.store.userVideo(uid(r), id)
	u.VideoID, u.Title, u.Channel, u.Duration, u.Start = "", "", "", 0, 0
	if err := a.store.saveUserVideo(uid(r), id, u); err != nil {
		a.fail(w, err)
		return
	}
	a.writeVideoState(w, r, id, access)
}

// putVideoSource: which source this person prefers for the song.
func (a *API) putVideoSource(w http.ResponseWriter, r *http.Request) {
	id, access, ok := a.videoSong(w, r)
	if !ok {
		return
	}
	var p struct {
		Source string `json:"source"`
	}
	if !decode(w, r, &p) {
		return
	}
	if p.Source != "" && p.Source != "navidrome" && p.Source != "youtube" {
		writeErr(w, http.StatusBadRequest, "source is navidrome, youtube or empty")
		return
	}
	u, _ := a.store.userVideo(uid(r), id)
	u.Source = p.Source
	if err := a.store.saveUserVideo(uid(r), id, u); err != nil {
		a.fail(w, err)
		return
	}
	a.writeVideoState(w, r, id, access)
}

func (a *API) putVideoSections(w http.ResponseWriter, r *http.Request) {
	id, access, ok := a.videoSong(w, r)
	if !ok {
		return
	}
	if !canEditAccess(access) {
		writeErr(w, http.StatusForbidden, "only people who can edit this song can map its sections")
		return
	}
	var p struct {
		Sections []SectionMark `json:"sections"`
	}
	if !decode(w, r, &p) {
		return
	}
	marks, err := cleanSections(p.Sections)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := a.store.saveVideoSections(id, marks); err != nil {
		a.fail(w, err)
		return
	}
	a.writeVideoState(w, r, id, access)
}
