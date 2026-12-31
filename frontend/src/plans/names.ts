/** What a plan is called: its file's name without the kind of file, unless it has nothing else. */
export function planName(filename: string): string {
  return filename.replace(/^(.+)\.(dwg|dxf|pdf|png|jpe?g|webp)$/i, "$1");
}

/** What it was made from: "CAD drawing", "PDF" or "Picture". */
export function planKind(filename: string): string {
  if (/\.(dwg|dxf)$/i.test(filename)) return "CAD drawing";
  return /\.pdf$/i.test(filename) ? "PDF" : "Picture";
}
