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
  pinned: true,
};
const payouts = { id: "payouts", label: "Payouts", url: "http://tools.example.com/payouts" };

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

    for (const broken of ["[{", JSON.stringify([mail, { id: "nameless" }])]) {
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
