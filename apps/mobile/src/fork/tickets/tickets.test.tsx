// oxlint-disable t3code/no-mock-soup-in-tests -- React Native has no renderer here; what is under test is which machine and link a text leads to
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { Tickets } from "@t3tools/client-runtime/ticket-links";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

const asked = vi.hoisted(() => ({
  machines: [] as Array<string | null>,
  opened: [] as Array<{ url: string; context: unknown }>,
}));

vi.mock("react-native", () => ({
  Text: ({ children, onPress }: { children: ReactNode; onPress?: () => void }) => (
    <a onClick={onPress}>{children}</a>
  ),
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Pressable: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@react-navigation/native", async () => {
  const { createContext } = await import("react");
  return {
    NavigationRouteContext: createContext({ params: { environmentId: "captains-machine" } }),
  };
});
vi.mock("../../native/useOpenPullRequest", () => ({
  useOpenPullRequest: (options?: { context: unknown }) => (url: string) =>
    void asked.opened.push({ url, context: options?.context }),
}));
vi.mock("./ticketService", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    ticketServiceAtom: (environmentId: string | null) => {
      asked.machines.push(environmentId);
      return Atom.make({ tickets });
    },
  };
});
vi.mock("../../state/entities", () => ({
  useProjects: () => [{ id: "crew-project", environmentId: "crew-machine" }],
  useQuietThreadShellSelector: () => null,
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../features/threads/useOpenLinkedThread", () => ({
  useOpenLinkedThread: () => vi.fn(),
}));
vi.mock("../captains/CaptainPortrait", () => ({ CaptainPortrait: () => null }));
vi.mock("../captains/captainsState", () => ({ useCaptainOfSender: () => null }));

const tickets: Tickets = {
  address: "https://desk.test",
  scope: "DESK",
  prefixes: ["ABC"],
  linkPrefixes: ["https://old.example/ABC/issues/"],
};
const TICKET = "https://desk.test/tickets/ABC-1";

const { CrewEvents } = await import("../captains/CrewEvents");
const { markdownWithTickets, TicketText } = await import("./tickets");
const { formatThreadLink } = await import("@t3tools/shared/threadLinks");

async function draw(node: ReactNode) {
  asked.machines.length = 0;
  asked.opened.length = 0;
  const container = document.createElement("div");
  await act(async () => createRoot(container).render(node));
  return container;
}

describe("tickets on the phone", () => {
  it.each([
    [`${TICKET}.`, TICKET],
    ["https://old.example/ABC/issues/ABC-1", "https://old.example/ABC/issues/ABC-1"],
    ["ABC-1", "ABC-1"],
  ])("opens the ticket that is all a plain text has: %s", async (text, label) => {
    const container = await draw(<TicketText text={text} />);
    const link = container.querySelector("a")!;
    expect([link.textContent, container.textContent]).toEqual([label, text]);
    link.click();
    expect(asked.opened.map(({ url }) => url)).toEqual([TICKET]);
  });

  it.each([
    ["ABC-1.", `[ABC-1](${TICKET}).`],
    ["`ABC-1`", `[\`ABC-1\`](${TICKET})`],
    [`[ticket](${TICKET})`, `[ticket](${TICKET})`],
  ])("gives the native renderer a link for %s", (markdown, expected) => {
    expect(markdownWithTickets(markdown, tickets)).toBe(expected);
  });

  it("reads a crew report's ticket on the crew thread's machine, not its captain's", async () => {
    const crew = {
      environmentId: EnvironmentId.make("crew-machine"),
      threadId: ThreadId.make("form-fix"),
    };
    const container = await draw(
      <CrewEvents
        environmentId={EnvironmentId.make("captains-machine")}
        message={
          {
            role: "user",
            text: `[Crew report: 1 thread]\n\n## ${formatThreadLink(crew, "Form fix")}: run completed, job open\n\nLast reply:\n\nABC-1 is fixed.`,
            createdBy: "agent",
            creationSource: "server",
          } as never
        }
      >
        none
      </CrewEvents>,
    );
    expect(new Set(asked.machines)).toEqual(new Set(["crew-machine"]));
    container.querySelector("a")!.click();
    expect(asked.opened).toEqual([
      { url: TICKET, context: { environmentId: "crew-machine", projectId: "crew-project" } },
    ]);
  });
});
