/** Fork: the answers an ask offers, the recommended one first (FORK.md "Captains"). */

export interface AskOption {
  /** What is sent when it is picked. */
  readonly value: string;
  readonly label: string;
  readonly description?: string;
  readonly recommended: boolean;
}

const RECOMMENDED = /\s*[([]\s*recommended\s*[)\]]\s*$/i;

/** Agents mark the option they would take in its label, as their own question tools ask them to. */
export function askOptions(
  options: ReadonlyArray<{
    readonly label: string;
    readonly value?: string | undefined;
    readonly description?: string | undefined;
    readonly recommended?: boolean | undefined;
  }>,
): ReadonlyArray<AskOption> {
  const read = options.map(({ label, value, description, recommended }) => ({
    value: value ?? label,
    label: label.replace(RECOMMENDED, ""),
    ...(description && description !== label ? { description } : {}),
    recommended: recommended ?? RECOMMENDED.test(label),
  }));
  return [
    ...read.filter((option) => option.recommended),
    ...read.filter((option) => !option.recommended),
  ];
}
