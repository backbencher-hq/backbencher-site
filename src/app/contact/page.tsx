import { permanentRedirect } from "next/navigation"
import { REDIRECTS } from "@/lib/redirects"

// /contact — contact channels live on /support (FAQ first, then the
// still-have-questions block). The path is permanently redirected; the old URL
// stays valid for bookmarks and search-engine results.
export default function ContactPage(): never {
  // `redirect()` defaults to 307 (temporary), which tells a crawler to KEEP the
  // old URL. These routes are retired for good, and the copy above says
  // "permanently", so the status must say it too: a permanent redirect is what
  // transfers the old URL's signal to its destination.
  permanentRedirect(REDIRECTS["/contact"])
}
