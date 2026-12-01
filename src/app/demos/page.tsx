import { permanentRedirect } from "next/navigation"
import { REDIRECTS } from "@/lib/redirects"

// /demos — retired. The two product films were withdrawn after review (pacing
// and craft, not truth); this path permanently redirects to the editor page,
// where the surviving machine-verified material lives.
export default function DemosPage(): never {
  // `redirect()` defaults to 307 (temporary), which tells a crawler to KEEP the
  // old URL. These routes are retired for good, and the copy above says
  // "permanently", so the status must say it too: a permanent redirect is what
  // transfers the old URL's signal to its destination.
  permanentRedirect(REDIRECTS["/demos"])
}
