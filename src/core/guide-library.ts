import { GUIDE_DOCUMENT_PATTERN, parseGuidePoints, type GuidePoint } from './guide-points';

/**
 * The style guide of a project, read from Babel's Library with Babel's own requests
 * (`project.listProjectDocuments`, `project.getProjectDocument`; the signed-in session). Used by
 * the appeal helper and, with the same code, by its startup check.
 */

export type GuideDocumentRef = { documentId: string; version: number; name: string };
export type GuideDocument = GuideDocumentRef & { points: GuidePoint[] };

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** One tRPC query as Babel's client sends it: a batch of one, GET. */
async function query(fetchFn: Fetch, path: string, input: Record<string, string>): Promise<unknown> {
  const url = `/api/trpc/${path}?batch=1&input=${encodeURIComponent(JSON.stringify({ 0: { json: input } }))}`;
  const response = await fetchFn(url, { credentials: 'include' });
  if (!response.ok) throw new Error(`${path} answered ${response.status}`);
  const body = await response.json();
  const data = Array.isArray(body) ? body[0]?.result?.data : null;
  if (!data || !('json' in data)) throw new Error(`${path} has no result`);
  return data.json;
}

/** The project's style guide among its Library documents: the one markdown document Babel names so. */
export async function findGuideDocument(fetchFn: Fetch, projectId: string): Promise<GuideDocumentRef | null> {
  const documents = await query(fetchFn, 'project.listProjectDocuments', { projectId });
  if (!Array.isArray(documents)) throw new Error('project.listProjectDocuments is not a list');
  const guides = documents.filter(entry => entry?.kind === 'markdown' && typeof entry.documentId === 'string' &&
    (GUIDE_DOCUMENT_PATTERN.test(String(entry.name ?? '')) || GUIDE_DOCUMENT_PATTERN.test(String(entry.label ?? ''))));
  // A project may keep no guide in its Library; two would leave the point numbers ambiguous.
  if (!guides.length) return null;
  if (guides.length > 1) throw new Error(`${guides.length} Library documents are named as the style guide`);
  const version = guides[0].latest?.version;
  if (typeof version !== 'number') throw new Error('The style guide has no version');
  return { documentId: guides[0].documentId, version, name: String(guides[0].name ?? '') };
}

/** The guide's numbered points, parsed from the document's markdown. */
export async function readGuideDocument(fetchFn: Fetch, projectId: string, ref: GuideDocumentRef): Promise<GuideDocument> {
  const document = await query(fetchFn, 'project.getProjectDocument', { projectId, documentId: ref.documentId }) as
    { body?: { kind?: unknown; content?: unknown } } | null;
  const content = document?.body?.content;
  if (document?.body?.kind !== 'markdown' || typeof content !== 'string') throw new Error('The style guide is not markdown');
  const points = parseGuidePoints(content);
  if (!points.length) throw new Error('The style guide has no numbered headings');
  return { ...ref, points };
}
