import { useParams } from "wouter";
import { MarketPage } from "./MarketPage";

function decodeSlugParam(raw: string | undefined): string {
  const input = raw ?? "";
  let decoded = input;
  try {
    decoded = decodeURIComponent(input);
  } catch {
    decoded = input;
  }
  const trimmed = decoded.trim();
  return trimmed || "deepseek-v4.1-flash";
}

export function ModelDetailPage() {
  const params = useParams<{ slug?: string }>();
  const decodedSlug = decodeSlugParam(params.slug);
  return <MarketPage initialModelSlug={decodedSlug} fromModelsCatalog />;
}
