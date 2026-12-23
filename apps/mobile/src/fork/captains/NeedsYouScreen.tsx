import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { type Need, type NeedGroup, needGroups } from "@t3tools/client-runtime/state/needs-you";
import { T, useGT } from "gt-react-native";
import { useRef, useState } from "react";
import { Platform, type ScrollViewProps, SectionList, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { AnswerField } from "./AnswerField";
import { AskRow, SourceError } from "./AskRow";
import { CaptainPortrait } from "./CaptainPortrait";
import { needsYouAtom, outsideAsksAtom } from "./captainsState";
import { FoldingHeader } from "./FoldingHeader";
import { useAnswers } from "./useAnswers";

type Row = Need | { readonly type: "error"; readonly key: string; readonly error: string };
interface Section {
  readonly key: string;
  readonly group: NeedGroup;
  readonly data: ReadonlyArray<Row>;
}

const toggled = (keys: ReadonlySet<string>, key: string): ReadonlySet<string> => {
  const next = new Set(keys);
  if (!next.delete(key)) next.add(key);
  return next;
};

/** Where the list has a row. It counts a section's heading as its first item. */
function placeOf(sections: ReadonlyArray<Section>, key: string) {
  const sectionIndex = sections.findIndex(({ data }) => data.some((row) => row.key === key));
  const section = sections[sectionIndex];
  return section === undefined
    ? null
    : { sectionIndex, itemIndex: section.data.findIndex((row) => row.key === key) + 1 };
}

const rowsOf = ({ key, error, needs }: NeedGroup): ReadonlyArray<Row> =>
  error === null ? needs : [{ type: "error", key: `${key}:error`, error }, ...needs];

function GroupHeader(props: {
  readonly group: NeedGroup;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const { captain, source, needs } = props.group;
  return (
    <FoldingHeader
      size="large"
      leading={
        captain ? (
          <CaptainPortrait face={captain.captain.face} size={40} radius={11} />
        ) : (
          <View className="size-[40px] items-center justify-center rounded-[11px] bg-grouped-card">
            <SymbolView
              name={source ? "user.exclamation" : "bubble.left.and.bubble.right"}
              size={20}
              tintColorClassName="accent-foreground-muted"
            />
          </View>
        )
      }
      title={captain?.captain.name ?? source?.label ?? gt`Threads`}
      count={needs.length}
      expanded={props.expanded}
      onToggle={props.onToggle}
    />
  );
}

const renderScrollView = (props: ScrollViewProps) => <NativeScrollView {...props} />;

/**
 * Fork: everything that waits on the user, over all captains, threads and machines, in one list
 * (FORK.md "Captains"). `captain` is the key of the one whose chat it was opened from: its asks
 * come first, so that another captain's long list is not in the way.
 */
export function NeedsYouScreen({
  route,
}: StaticScreenProps<{ readonly captain?: string } | undefined>) {
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const needs = useAtomValue(needsYouAtom);
  const allGroups = needGroups(needs, useAtomValue(outsideAsksAtom));
  const from = route.params?.captain;
  const groups = [
    ...allGroups.filter((group) => group.key === from),
    ...allGroups.filter((group) => group.key !== from),
  ];
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set());
  const { drafts, reply, sending, setReply, send, write } = useAnswers(needs);
  const listRef = useRef<SectionList<Row, Section>>(null);
  const sections = groups.map((group): Section => ({
    key: group.key,
    group,
    data: folded.has(group.key) ? [] : rowsOf(group),
  }));

  const showAsk = (key: string) => {
    const place = placeOf(sections, key);
    if (place) listRef.current?.scrollToLocation({ ...place, animated: false });
  };

  return (
    <KeyboardAvoidingView
      automaticOffset
      behavior="height"
      className={Platform.OS === "android" ? "flex-1 bg-header" : "flex-1 bg-screen"}
    >
      <AppBar title={gt`Needs you`} onBack={() => navigation.goBack()} hideBottomBorder />
      <ScreenContent surface="screen">
        {groups.length === 0 ? (
          <View className="flex-1 items-center justify-center px-8">
            <Text className="text-center text-base text-foreground-muted">
              <T>Nothing needs you</T>
            </Text>
          </View>
        ) : (
          <View
            className="flex-1"
            // The keyboard makes the list shorter; the question being answered stays in it.
            onLayout={() => {
              if (reply !== null) showAsk(reply.key);
            }}
          >
            <SectionList<Row, Section>
              ref={listRef}
              sections={sections}
              keyExtractor={(row) => row.key}
              renderSectionHeader={({ section }) => (
                <GroupHeader
                  group={section.group}
                  expanded={!folded.has(section.key)}
                  onToggle={() => setFolded(toggled(folded, section.key))}
                />
              )}
              renderItem={({ item }) =>
                item.type === "error" ? (
                  <SourceError error={item.error} />
                ) : (
                  <AskRow
                    need={item}
                    sending={sending.has(item.key)}
                    draft={drafts[item.key] ?? ""}
                    onSend={send}
                    onReply={setReply}
                  />
                )
              }
              stickySectionHeadersEnabled
              // A row that was never drawn has no known place; the field repeats its question.
              onScrollToIndexFailed={() => {}}
              renderScrollComponent={Platform.OS === "ios" ? renderScrollView : undefined}
              contentInsetAdjustmentBehavior="automatic"
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 24) }}
            />
          </View>
        )}
        {reply ? (
          <AnswerField
            key={reply.key}
            question={reply.question}
            value={drafts[reply.key] ?? ""}
            onChange={(words) => write(reply.key, words)}
            onSend={() => {
              const words = (drafts[reply.key] ?? "").trim();
              if (words) send(reply.key, () => reply.send({ words }));
            }}
            onClose={() => setReply(null)}
          />
        ) : null}
      </ScreenContent>
    </KeyboardAvoidingView>
  );
}
