import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { askOptions } from "@t3tools/client-runtime/state/ask-options";
import type { ThreadAsk } from "@t3tools/client-runtime/state/captains";
import type { Need, OutsideNeed, ThreadNeed } from "@t3tools/client-runtime/state/needs-you";
import { msg, T, useGT, useMessages } from "gt-react-native";
import { memo } from "react";
import { Pressable, View } from "react-native";

import { RelativeTime } from "../../components/RelativeTime";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ChildApproval } from "../../features/threads/ChildThreadApprovals";
import { useOpenLinkedThread } from "../../features/threads/useOpenLinkedThread";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { environmentThreadDetails } from "../../state/threads";
import { answerOutside, answerQuestion, answerSentence } from "./answerAsk";
import { AskCard, type AskRowState } from "./AskCard";
import { askText } from "./captainsState";

interface ThreadAskProps<Ask extends ThreadAsk> {
  readonly need: ThreadNeed;
  readonly ask: Ask;
  readonly state: AskRowState;
}

function useOpenAsker({ thread }: ThreadNeed) {
  const open = useOpenLinkedThread();
  return () => open({ environmentId: String(thread.environmentId), threadId: String(thread.id) });
}

/** The way to the thread that asks. A captain's own asks stand right under its name. */
function AskedBy({ need, onOpen }: { readonly need: ThreadNeed; readonly onOpen: () => void }) {
  const m = useMessages();
  const isCaptain = need.captain?.thread === need.thread;
  return (
    <Pressable
      accessibilityRole="link"
      hitSlop={8}
      onPress={onOpen}
      className="min-w-0 shrink flex-row items-center gap-1 active:opacity-70"
    >
      <Text numberOfLines={1} className="shrink text-sm text-foreground-muted">
        {isCaptain ? m(msg("Open chat")) : need.thread.title}
      </Text>
      <SymbolView name="chevron.right" size={12} tintColorClassName="accent-foreground-muted" />
    </Pressable>
  );
}

const askedAt = ({ thread }: ThreadNeed) =>
  thread.pendingUserInputAt ?? thread.latestRun?.completedAt ?? thread.updatedAt;

function SentenceAsk({
  need,
  ask,
  state,
}: ThreadAskProps<Extract<ThreadAsk, { readonly type: "sentence" }>>) {
  const onOpen = useOpenAsker(need);
  return (
    <AskCard
      askKey={need.key}
      state={state}
      who={<AskedBy need={need} onOpen={onOpen} />}
      age={<RelativeTime timestamp={askedAt(need)} />}
      question={ask.text}
      details=""
      options={[]}
      allowWords
      send={answerSentence(need.thread, ask)}
    />
  );
}

/** A question or an approval that holds a run. The thread's detail, read while the row shows, has its words. */
function RequestAsk({ need, ask, state }: ThreadAskProps<ThreadAsk>) {
  const m = useMessages();
  const gt = useGT();
  const onOpen = useOpenAsker(need);
  const { thread } = need;
  const ref = scopeThreadRef(thread.environmentId, thread.id);
  const pending = useAtomValue(environmentThreadDetails.pendingRequestsAtom(ref));
  const request = ask.type === "question" ? pending?.userInputs[0] : undefined;
  // Several questions, or a choice of several options, are answered in the thread's own form.
  const question =
    request?.questions.length === 1 && !request.questions[0]!.multiSelect
      ? request.questions[0]!
      : null;
  const approvals = ask.type === "approval" ? (pending?.approvals ?? []) : [];
  return (
    <AskCard
      askKey={need.key}
      state={state}
      who={<AskedBy need={need} onOpen={onOpen} />}
      age={<RelativeTime timestamp={request?.createdAt ?? askedAt(need)} />}
      question={
        request ? request.questions.map((each) => each.question).join("\n\n") : askText(ask, m)
      }
      details=""
      options={question ? askOptions(question.options) : []}
      allowWords={question !== null && question.allowCustomAnswer !== false}
      send={request && question ? answerQuestion(thread, request) : null}
    >
      {approvals.length > 0 ? (
        // The card brings margins for its place above a message box.
        <View className="-mx-3.5">
          {approvals.map((approval) => (
            <ChildApproval
              key={approval.requestId}
              entry={{ thread: ref, title: thread.title, approval }}
            />
          ))}
        </View>
      ) : question === null ? (
        <Button label={gt`Open thread`} onPress={onOpen} fullWidth />
      ) : null}
    </AskCard>
  );
}

/** An ask that a machine read from outside T3, answered through the same machine. */
function OutsideAsk(props: { readonly need: OutsideNeed; readonly state: AskRowState }) {
  const gt = useGT();
  const { need, state } = props;
  const { ask, source } = need;
  const { link } = ask;
  const label = (
    <Text numberOfLines={1} className="shrink text-sm text-foreground-muted">
      {source.label}
    </Text>
  );
  return (
    <AskCard
      askKey={need.key}
      state={state}
      who={
        link ? (
          <Pressable
            accessibilityRole="link"
            accessibilityLabel={gt`Open in ${{ source: source.label }}`}
            hitSlop={8}
            onPress={() => void tryOpenWebLink(link)}
            className="min-w-0 shrink flex-row items-center gap-1 active:opacity-70"
          >
            {label}
            <SymbolView
              name="arrow.up.right"
              size={14}
              tintColorClassName="accent-foreground-muted"
            />
          </Pressable>
        ) : // Without a captain the group already has the source's name.
        need.captain ? (
          label
        ) : null
      }
      age={ask.askedAt ? <RelativeTime timestamp={ask.askedAt} /> : null}
      question={ask.question}
      details={[ask.context, ask.detail].filter(Boolean).join("\n\n")}
      options={askOptions(
        (ask.options ?? []).map(({ id, label: option, detail, recommended }) => ({
          value: id,
          label: option,
          description: detail,
          recommended,
        })),
      )}
      allowWords={ask.allowText}
      send={answerOutside(need)}
    />
  );
}

/** Memoized, so that writing one answer draws only the row it belongs to. */
export const AskRow = memo(function AskRow(props: {
  readonly need: Need;
  readonly sending: boolean;
  readonly draft: string;
  readonly onSend: AskRowState["onSend"];
  readonly onReply: AskRowState["onReply"];
}) {
  const { need, ...state } = props;
  if (need.type === "outside") return <OutsideAsk need={need} state={state} />;
  return need.ask.type === "sentence" ? (
    <SentenceAsk need={need} ask={need.ask} state={state} />
  ) : (
    <RequestAsk need={need} ask={need.ask} state={state} />
  );
});

/** Why a source's asks are missing. */
export function SourceError({ error }: { readonly error: string }) {
  return (
    <View className="gap-1 border-b border-border px-4 py-4">
      <Text className="text-base text-foreground">
        <T>Its asks could not be read.</T>
      </Text>
      <Text selectable className="text-sm text-foreground-muted">
        {error}
      </Text>
    </View>
  );
}
