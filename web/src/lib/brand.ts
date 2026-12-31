// The site's name and descriptor live here so a rename is one edit.
export const SITE_NAME = "Model Behavior";
export const SITE_DESCRIPTOR = "AI policy influence, on the record";
// The public address, for canonical links, share images, the sitemap, and llms.txt.
export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL ?? "https://model-behavior.vercel.app").replace(/\/$/, "");
