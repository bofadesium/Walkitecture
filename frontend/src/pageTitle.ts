import { useEffect } from "react";

const SITE = "Walkitecture";

/** What a page is called on the browser's tab, in its history and bookmarks, and above it in the PICO app. */
export function usePageTitle(name?: string): void {
  useEffect(() => {
    document.title = name ? `${name} – ${SITE}` : SITE;
  }, [name]);
}
