/**
 * The numbered points of the project's style guide, read from the guide itself. Babel's Library
 * serves the guide as markdown whose headings carry the numbers the review form asks for
 * (`#### 2.7.7 Единицы измерения`, `### **2.9 Обязательное употребление буквы “ё”**`).
 */

export type GuidePoint = {
  /** The point's number: `2.7.7`. */
  id: string;
  title: string;
  /** The point's own text, without its sub-points, as plain text. */
  text: string;
};

/** Library documents that are the style guide, by Babel's own name or label for them. */
export const GUIDE_DOCUMENT_PATTERN = /style guide|гайд проекта/i;

const HEADING = /^#{1,6}\s*(.*?)\s*#*\s*$/;
const NUMBERED = /^(\d+(?:\.\d+)*)\.?\s+(.+)$/;

/** Markdown to the words a person reads: no emphasis marks, table rules, images or link targets. */
function plain(markdown: string): string {
  return markdown
    .replace(/!\[[^\]]*]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)]\([^)]*\)/g, '$1')
    .replace(/^\s*\|?[\s:|-]*-{3,}[\s:|-]*\|?\s*$/gm, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/[ \t]*\|[ \t]*/g, ' | ')
    .replace(/[ \t]+/g, ' ')
    .replace(/^ \| | \| $/gm, '')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

/** Every numbered heading of `markdown` with the text under it, in document order. */
export function parseGuidePoints(markdown: string): GuidePoint[] {
  const points: GuidePoint[] = [];
  let current: { id: string; title: string; lines: string[] } | null = null;
  const close = () => {
    if (current) points.push({ id: current.id, title: current.title, text: plain(current.lines.join('\n')) });
    current = null;
  };
  for (const line of markdown.split(/\r?\n/)) {
    const heading = HEADING.exec(line);
    if (heading && line.startsWith('#')) {
      close();
      const numbered = NUMBERED.exec(heading[1].replace(/\*\*|__/g, '').trim());
      if (numbered) current = { id: numbered[1], title: numbered[2].replace(/[:\s]+$/, ''), lines: [] };
      continue;
    }
    current?.lines.push(line);
  }
  close();
  return points;
}
