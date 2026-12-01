import { permanentRedirect } from "next/navigation"
import { REDIRECTS } from "@/lib/redirects"

// /troubleshooting — symptom-based fixes live in the docs page (one source of
// truth). The path is permanently redirected; the old URL stays valid for
// bookmarks and search-engine results.
export default function TroubleshootingPage(): never {
  // `redirect()` defaults to 307 (temporary), which tells a crawler to KEEP the
  // old URL. These routes are retired for good, and the copy above says
  // "permanently", so the status must say it too: a permanent redirect is what
  // transfers the old URL's signal to its destination.
  permanentRedirect(REDIRECTS["/troubleshooting"])
}
