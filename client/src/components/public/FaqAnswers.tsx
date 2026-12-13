import { faqs } from '../../lib/publicSite';

export function FaqAnswers({ summary = false }: { summary?: boolean }) {
  return (summary ? faqs.slice(0, 7) : faqs).map(([question, answer]) => (
    <details key={question}>
      <summary>{question}</summary>
      <p>{answer}</p>
    </details>
  ));
}
