import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { markdownProseDirection } from "@t3tools/shared/textDirection";
import { part, plural, T, useGT } from "gt-react-native";
import { type ReactNode, useState } from "react";
import { Keyboard, Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { useMarkdownPreviewStyles } from "../../features/files/FileMarkdownPreview";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { useThreadShell } from "../../state/entities";
import { useThreadOutline } from "../../state/use-thread-detail";
import { useOpenLinkHere } from "../tickets/tickets";

const NO_ASKS: ReadonlyArray<{ readonly kind: string; readonly text: string }> = [];

/** What the thread's agent keeps for the user, and what it asks; null while there is neither. */
function useThreadNotes(ref: ScopedThreadRef | null) {
  const asks = useThreadShell(ref)?.triage?.needs ?? NO_ASKS;
  const notes = useThreadOutline(ref)?.projection.thread.notes ?? null;
  return notes === null && asks.length === 0 ? null : { asks, notes };
}

function Section(props: { readonly title: ReactNode; readonly children: ReactNode }) {
  return (
    <View className="gap-2">
      <Text className="text-sm text-foreground-muted">{props.title}</Text>
      {props.children}
    </View>
  );
}

function Line({ text }: { readonly text: string }) {
  const styles = useMarkdownPreviewStyles();
  const openLink = useOpenLinkHere();
  return (
    <SelectableMarkdownText
      markdown={text}
      textStyle={styles.nativeTextStyle}
      writingDirection={markdownProseDirection(text)}
      onLinkPress={(href) => void openLink(href)}
    />
  );
}

function AskItem(props: {
  readonly number: number;
  readonly text: string;
  readonly more: string | undefined;
}) {
  const [open, setOpen] = useState(false);
  return (
    <View className="flex-row gap-3">
      <Text textRole="body" className="tabular-nums text-foreground-muted">
        {props.number}
      </Text>
      <View className="min-w-0 flex-1">
        <Text selectable textRole="body" className="text-foreground">
          {props.text}
        </Text>
        {props.more ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: open }}
            onPress={() => setOpen(!open)}
            className="min-h-[44px] justify-center self-start active:opacity-70"
          >
            <Text className="text-sm text-foreground-muted">
              {open ? <T>Show less</T> : <T>Read more</T>}
            </Text>
          </Pressable>
        ) : null}
        {open && props.more ? <Line text={props.more} /> : null}
      </View>
    </View>
  );
}

/**
 * Fork: above the message box, the way to the thread's notes: how much waits for an answer, else that
 * there are notes (FORK.md "Thread notes").
 */
export function ThreadNotesPill({ threadRef }: { readonly threadRef: ScopedThreadRef | null }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const kept = useThreadNotes(threadRef);
  if (kept === null) return null;
  const { asks, notes } = kept;
  const count = asks.length;
  return (
    <>
      <Pressable
        accessibilityRole="button"
        onPress={() => {
          Keyboard.dismiss();
          setOpen(true);
        }}
        className="mx-4 mb-2 min-h-[44px] max-w-full flex-row items-center gap-2 self-center rounded-full border border-border bg-card px-3.5 active:opacity-70"
      >
        <Text className="text-sm tabular-nums text-foreground">
          {count === 0
            ? gt`Notes`
            : gt`${plural(
                { count },
                {
                  one: part`${{ count }} question for you`,
                  other: part`${{ count }} questions for you`,
                },
              )}`}
        </Text>
        <SymbolView name="chevron.right" size={14} tintColorClassName="accent-foreground-muted" />
      </Pressable>
      {open ? (
        <Sheet title={gt`Notes`} onClose={() => setOpen(false)}>
          <SheetScrollView
            contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 12, gap: 24 }}
          >
            {notes?.about ? (
              <Text selectable textRole="title" className="text-foreground">
                {notes.about}
              </Text>
            ) : null}
            {count > 0 ? (
              <Section title={<T>Needs you</T>}>
                <View className="gap-4">
                  {asks.map(({ text }, index) => (
                    <AskItem
                      // oxlint-disable-next-line react/no-array-index-key -- two asks may read alike
                      key={`${index}:${text}`}
                      number={index + 1}
                      text={text}
                      more={notes?.details.find(({ ask }) => ask === text)?.text}
                    />
                  ))}
                </View>
              </Section>
            ) : null}
            {notes?.now ? (
              <Section title={<T context="thread notes: what is happening">Now</T>}>
                <Line text={notes.now} />
              </Section>
            ) : null}
            {notes?.next.length ? (
              <Section title={<T context="thread notes: what comes">Next</T>}>
                {notes.next.map((text, index) => (
                  // oxlint-disable-next-line react/no-array-index-key -- rewritten as a whole
                  <Line key={index} text={text} />
                ))}
              </Section>
            ) : null}
            {notes?.done.length ? (
              <Section title={<T context="thread notes: what is finished">Done</T>}>
                {notes.done.map((text, index) => (
                  // oxlint-disable-next-line react/no-array-index-key -- rewritten as a whole
                  <Line key={index} text={text} />
                ))}
              </Section>
            ) : null}
          </SheetScrollView>
        </Sheet>
      ) : null}
    </>
  );
}
