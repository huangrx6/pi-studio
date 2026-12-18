import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

// A hover preview has no navigation, image loading, form controls or copy buttons.
const components: Components = {
  a: ({ children }) => <span className="hint-link">{children}</span>,
  img: ({ alt }) => <>{alt}</>,
  input: ({ checked }) => <>{checked ? '☑' : '☐'}</>,
  p: ({ children }) => <span className="hint-paragraph">{children}</span>,
};

export default function HintMarkdown({ text }: { text: string }) {
  return <span className="hint-markdown">
    <ReactMarkdown skipHtml remarkPlugins={[remarkGfm]} components={components}>{text}</ReactMarkdown>
  </span>;
}
