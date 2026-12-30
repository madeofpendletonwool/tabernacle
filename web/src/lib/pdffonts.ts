// DejaVu fonts for PDFs: they cover accented Latin, Greek, Cyrillic, curly
// quotes and the ♯/♭ signs that the PDF standard fonts lack. Only fetched
// when someone exports a PDF.
import sans from 'dejavu-fonts-ttf/ttf/DejaVuSans.ttf?url';
import sansBold from 'dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf?url';
import mono from 'dejavu-fonts-ttf/ttf/DejaVuSansMono.ttf?url';
import monoBold from 'dejavu-fonts-ttf/ttf/DejaVuSansMono-Bold.ttf?url';

const URLS: Record<string, string> = {
  'DejaVuSans.ttf': sans,
  'DejaVuSans-Bold.ttf': sansBold,
  'DejaVuSansMono.ttf': mono,
  'DejaVuSansMono-Bold.ttf': monoBold,
};

export async function browserFontLoader(file: string): Promise<ArrayBuffer> {
  const res = await fetch(URLS[file]);
  if (!res.ok) throw new Error(`Couldn't load font ${file}`);
  return res.arrayBuffer();
}
