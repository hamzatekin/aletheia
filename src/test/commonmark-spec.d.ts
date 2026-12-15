/** The CommonMark spec's examples (the commonmark-spec package ships no types). */
declare module 'commonmark-spec' {
  export const tests: { markdown: string; html: string; number: number; section: string }[];
}
