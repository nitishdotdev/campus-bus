import { faqs } from '../../lib/publicSite';

export function FaqAnswers() {
  return faqs.map(([question, answer]) => (
    <details key={question}>
      <summary>{question}</summary>
      <p>{answer}</p>
    </details>
  ));
}
