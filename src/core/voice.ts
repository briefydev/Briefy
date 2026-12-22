// The supervisor's voice, written so a program can check it (§27 P8). A staff engineer answers with the answer:
// the first line carries it — a number, a path, a task id, a verdict, a next step — and the whole reply is short
// unless being explained is what was asked for.
//
// What a program can count of a reply — the shape of its first line, its lines, its openers — is the tests' to judge
// (`voice-fixture.ts`); the product only tells the model the lengths below.

/** Lines a reply is asked to be. Four for an answer (task row 81, the owner: "people struggle for ugly responses and
 *  they keep on saying answer me in precise way"): the answer, and at most three lines that it needs. Twelve is R24's
 *  ceiling, for a reply that was *asked* to explain. Both are what the model is told is usual, never a cut: a needed
 *  fact is never dropped to stay short (task row 95, the owner: "noone will use briefy chat if its not the smartest"),
 *  and since 2026-11-26 the prefix says so as a length that is usual, not a limit (`harness/prefix-segments.ts`) — a
 *  model holds a hard limit so closely that its prose turns choppy. Briefy's own replies are held to four (E78), and
 *  twice twelve is where a long answer's tail folds (`ui/screens/streamed.ts foldAt`). */
export const VOICE = { answerLines: 4, explainedLines: 12 } as const;
