import { assert, it } from "@effect/vitest";

import { shouldPreserveAssistantLineBreaks } from "./assistantInsights.ts";
import { closingNeeds, splitClosingLines, type ThreadNeed } from "./closingLine.ts";

const money = { kind: "money", text: "Approve $341.04 to the US seller?" };
const taste = { kind: "taste", text: "Pick a picture; I would take B." };
const cases: ReadonlyArray<readonly [string, string, ReadonlyArray<ThreadNeed> | null]> = [
  ["plain", "All live.\n\nNothing needed from you.", []],
  ["no full stop, bold", "All live.\n\n**Nothing needed from you**", []],
  ["one ask", `Ready.\n\nNeeds you (money): ${money.text}`, [money]],
  ["bold label", `Ready.\n\n**Needs you (money):** ${money.text}`, [money]],
  [
    "two asks as a list",
    `Ready.\n\n- Needs you (money): ${money.text}\n- Needs you (taste): ${taste.text}`,
    [money, taste],
  ],
  [
    "two asks as paragraphs",
    `Ready.\n\nNeeds you (money): ${money.text}\n\nNeeds you (Taste): ${taste.text}\n`,
    [money, taste],
  ],
  ["an earlier line does not count", `Needs you (money): ${money.text}\n\nI did it anyway.`, null],
  ["no line", "Want me to ship it?", null],
  ["the sentence inside a sentence", "So there is nothing needed from you.", null],
  [
    "a name with two underscores",
    "Needs you (production setting): Set `Some__Key` to 4.",
    [{ kind: "production setting", text: "Set Some__Key to 4." }],
  ],
  ["a kind without text", "Needs you (money):", null],
  ["empty", "", null],
];

it("reads what the end of a reply asks of the user", () => {
  for (const [name, reply, needs] of cases) assert.deepEqual(closingNeeds(reply), needs, name);
});

it("takes the closing lines off a reply and keeps its asks whole", () => {
  const long = `Refill it${"?".repeat(400)}`;
  assert.deepEqual(
    splitClosingLines(
      `The wallet is empty.\n\n- **Needs you (money):** ${long}\nNeeds you (choice): Which card?\n`,
    ),
    { words: "The wallet is empty.", asks: [long, "Which card?"] },
  );
  assert.deepEqual(splitClosingLines("Nothing needed from you."), { words: "", asks: [] });
  const open = "Needs you (x): a?\n\nDone.";
  assert.deepEqual(splitClosingLines(open), { words: open, asks: [] });
});

it("keeps the line breaks of a reply that ends in asks", () => {
  const asks = `Needs you (money): ${money.text}\nNeeds you (taste): ${taste.text}`;
  assert.isTrue(shouldPreserveAssistantLineBreaks(`Ready.\n\n${asks}`));
  assert.isFalse(
    shouldPreserveAssistantLineBreaks("A reply\nwrapped by hand.\n\nNothing needed from you."),
  );
});
