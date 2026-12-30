FROM --platform=$BUILDPLATFORM node:24-alpine AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

FROM --platform=$BUILDPLATFORM golang:1.27-alpine AS server
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY *.go ./
COPY --from=web /src/web/dist ./web/dist
ARG VERSION=dev
ARG COMMIT=
ARG TARGETOS TARGETARCH
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath -ldflags="-s -w -X main.version=${VERSION} -X main.commit=${COMMIT} -X main.buildDate=$(date -u +%Y-%m-%dT%H:%M:%SZ)" -o /tabernacle .

FROM alpine:3.22
RUN adduser -D -H -u 10001 app && mkdir /data && chown app /data
COPY --from=server /tabernacle /usr/local/bin/tabernacle
COPY LICENSE THIRD_PARTY_LICENSES.md /usr/share/licenses/tabernacle/
USER app
WORKDIR /
# The database defaults to data/tabernacle.db, which is /data/tabernacle.db
# here. It isn't set with ENV so that an older SG_DB setting still applies.
VOLUME /data
EXPOSE 8080
ENTRYPOINT ["tabernacle"]
