import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

/** Only document structure and text. Marketplace content cannot navigate, embed images or load HTML. */
export default function MarketplaceMarkdown({ text }: { text: string }) {
  return <ReactMarkdown skipHtml unwrapDisallowed remarkPlugins={[remarkGfm]}
    allowedElements={["h1", "h2", "h3", "h4", "h5", "h6", "p", "ul", "ol", "li", "strong", "em", "del", "blockquote", "pre", "code", "hr", "br", "table", "thead", "tbody", "tr", "td", "th"]}>
    {text}
  </ReactMarkdown>;
}
