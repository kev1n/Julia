// oxlint-disable effecttsgo/node-builtin-import -- writes the server's own file with Node built-ins
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../../config.ts";
import { listPages } from "./pages.ts";

const mail = {
  id: "mail",
  label: "Mail",
  icon: "mail",
  url: "https://tools.example.com/mail",
  cards: "/mail/card/",
  discordSend: "/api/discord-send",
};
const alerts = { subscribe: "/api/alerts", show: "/alerts" };
const payouts = {
  id: "payouts",
  label: "Payouts",
  url: "http://tools.example.com/payouts",
  alerts,
};

it.effect("lists the web pages of the machine's file, and says when it cannot read it", () =>
  Effect.gen(function* () {
    const { environmentIdPath } = yield* ServerConfig.ServerConfig;
    const folder = NodePath.dirname(environmentIdPath);
    const write = (text: string) => {
      NodeFS.mkdirSync(folder, { recursive: true });
      NodeFS.writeFileSync(NodePath.join(folder, "fork-pages.json"), text);
    };

    assert.deepEqual(yield* listPages, { pages: [] });

    const script = { id: "script", label: "Script", url: "javascript:alert(1)" };
    const file = { id: "file", label: "File", url: "file:///etc/hosts" };
    const words = { id: "words", label: "Words", url: "tools" };
    write(JSON.stringify([mail, script, file, words, payouts]));
    assert.deepEqual(yield* listPages, { pages: [mail, payouts] });

    // A subscription goes to the page's own origin and a card comes from it, never another one.
    const elsewhere = ["//evil.example.com/a", "/\\evil.example.com", "https://evil.example.com/a"];
    for (const broken of [
      "[{",
      JSON.stringify([mail, { id: "nameless" }]),
      ...elsewhere.map((subscribe) =>
        JSON.stringify([{ ...mail, alerts: { ...alerts, subscribe } }]),
      ),
      ...elsewhere.map((cards) => JSON.stringify([{ ...mail, cards }])),
      ...elsewhere.map((discordSend) => JSON.stringify([{ ...mail, discordSend }])),
    ]) {
      write(broken);
      const { pages, error } = yield* listPages;
      assert.deepEqual(pages, []);
      assert.include(error, "fork-pages.json could not be read");
    }
  }).pipe(
    Effect.provide(
      ServerConfig.layerTest(process.cwd(), { prefix: "fork-pages-" }).pipe(
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
  ),
);
