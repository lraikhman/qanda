// A made-up questionnaire for the tests: 9 sections, 80 questions, and an assessor-only findings table. Nothing real in it.
const COUNTS = [5, 21, 9, 19, 6, 5, 6, 6, 3];
export function sampleTemplate() {
  const sections = COUNTS.map((n, i) => ({
    id: 's' + (i + 1), title: 'Sample section ' + (i + 1), kind: 'questions',
    questions: Array.from({ length: n }, (_, j) => ({ id: `${i + 1}.${j + 1}`, text: `Sample question ${i + 1}.${j + 1}: is this in place?` })),
  }));
  sections.push({ id: 's10', title: 'Sample findings', kind: 'findings', questions: [], columns: ['Area', 'Finding', 'Risk', 'Recommendation'] });
  return {
    schema: 1, slug: 'sample-questionnaire', title: 'Sample Questionnaire', description: 'A made-up questionnaire used by the tests.',
    responseHelp: 'Yes / Partial / No / Unknown / N/A.', outcomeLabel: 'Assessment outcome / exclusions', footer: 'Sample footer.',
    answerScale: [{ value: 'yes', label: 'Yes' }, { value: 'partial', label: 'Partial' }, { value: 'no', label: 'No' }, { value: 'unknown', label: 'Unknown' }, { value: 'na', label: 'N/A' }],
    sections,
  };
}
