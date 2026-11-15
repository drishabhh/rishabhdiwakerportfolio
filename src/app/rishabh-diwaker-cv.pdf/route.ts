import { pathnameFromBlobUrl } from "@/lib/blob-media";
import { RESUME_BLOB_PATH } from "@/lib/content-storage";
import { readContent } from "@/lib/content";
import { isExternalResumeUrl, resolveResumeDownloadUrl } from "@/lib/resume-download";
import { get } from "@vercel/blob";
import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Bundled copy, used only when no resume has been uploaded in the admin panel. */
const FALLBACK_PATH = "/resume/rishabh-diwaker-cv-fallback.pdf";

/* Short CDN cache so a new upload shows up within a minute. */
const CACHE = "public, max-age=0, s-maxage=60, must-revalidate";

function pdfResponse(body: ReadableStream<Uint8Array> | ArrayBuffer, filename: string, etag?: string) {
  return new NextResponse(body, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="${filename.replace(/"/g, "")}"`,
      "Cache-Control": CACHE,
      "X-Content-Type-Options": "nosniff",
      ...(etag ? { ETag: etag } : {}),
    },
  });
}

/**
 * The shareable CV link (rishabhdiwaker.com/rishabh-diwaker-cv.pdf) always serves the resume
 * most recently uploaded in the admin panel, whatever storage it lives in.
 */
export async function GET(request: NextRequest) {
  const content = await readContent();
  const raw = content.resume?.url?.trim() || "";
  const filename = content.resume?.downloadName?.trim() || "Rishabh-Diwaker-CV.pdf";

  try {
    /* Uploaded in admin → private Vercel Blob (same-origin media link or a raw blob URL) */
    const blobPath = raw.startsWith("/api/media/blob")
      ? new URL(raw, request.url).searchParams.get("pathname") || RESUME_BLOB_PATH
      : pathnameFromBlobUrl(raw);
    if (blobPath) {
      const pathname = blobPath;
      const result = await get(pathname, { access: "private" });
      if (result && result.statusCode === 200 && result.stream) {
        return pdfResponse(result.stream, filename, result.blob.etag);
      }
    } else if (isExternalResumeUrl(raw)) {
      /* GitHub raw file, Google Drive share link or any direct PDF link */
      const res = await fetch(resolveResumeDownloadUrl(raw), { cache: "no-store" });
      if (res.ok) return pdfResponse(await res.arrayBuffer(), filename);
      return NextResponse.redirect(resolveResumeDownloadUrl(raw), 307);
    } else if (raw && raw.split("?")[0] !== "/rishabh-diwaker-cv.pdf") {
      /* Local dev upload, e.g. /uploads/resume.pdf */
      return NextResponse.redirect(new URL(raw, request.url), 307);
    }
  } catch {
    /* fall back to the bundled copy below */
  }

  return NextResponse.redirect(new URL(FALLBACK_PATH, request.url), 307);
}
