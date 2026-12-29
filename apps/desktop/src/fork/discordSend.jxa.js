// Fork: types one approved text into the direct message box of the user's own Discord app and presses
// Enter (FORK.md "Outside pages"). Every check that fails or cannot be read stops before Enter. The
// last check and Enter are in this one process, with nothing between them.
// discordSend.ts appends `run`; discordSend.test.ts runs `sendInDiscord` with a made-up Mac.

// oxlint-disable-next-line no-unused-vars -- called by the `run` that discordSend.ts appends.
function sendInDiscord(request, mac) {
  const STEP_MS = 10000;
  // Discord trims the ends of a message, and an empty box may hold a zero-width character.
  const plain = (text) =>
    text
      .replace(/[\u200B\uFEFF]/g, "")
      .replace(/\r\n/g, "\n")
      .trim();

  /** The box of the intended conversation while it has the keyboard, or why there is none. */
  const look = () => {
    const front = mac.front();
    if (front === null || front.bundleId !== request.bundleId)
      return { problem: "Discord was not in front." };
    const focused = mac.focused(front.pid);
    // "Message @name" is the box for a new direct message; one that edits a sent message has no such name.
    if (
      focused === null ||
      focused.role !== "AXTextArea" ||
      !focused.names.some((name) => name.startsWith("Message @"))
    )
      return { problem: "Discord's box for a new direct message did not have the keyboard." };
    const path = /^[a-z]+:\/\/[^/]*([^?#]*)/.exec(focused.page || "");
    if (path === null || !path[1].endsWith("/channels/@me/" + request.channelId))
      return { problem: "Discord did not show that conversation." };
    if (typeof focused.text !== "string") return { problem: "The message box could not be read." };
    // Reading all that can take long, so what follows is what a key press needs to be true right now.
    if (mac.isOrphan()) return { problem: "The app was quit." };
    const stillInFront = mac.front();
    if (stillInFront === null || stillInFront.pid !== front.pid)
      return { problem: "Discord was not in front." };
    if (!mac.hasFocus(front.pid, focused.element))
      return { problem: "The keyboard went elsewhere while the message box was read." };
    // The Mac may have slept too. After this time the page lets the user settle the attempt, so Enter
    // would send it twice.
    if (mac.now() >= request.enterBefore) return { problem: "It took too long." };
    return { pid: front.pid, element: focused.element, text: plain(focused.text) };
  };
  /** Looks until `problemOf` has nothing against what it sees; the last problem once time is up. */
  const waitFor = (problemOf) => {
    const deadline = Math.min(mac.now() + STEP_MS, request.enterBefore);
    for (;;) {
      const seen = look();
      const problem = seen.problem || problemOf(seen);
      if (!problem) return seen;
      if (mac.isOrphan() || mac.now() >= deadline) return { problem };
      mac.sleep(100);
    }
  };
  const aborted = (detail) => ({ outcome: "aborted", detail });

  if (!mac.trusted()) return aborted("Accessibility is switched off for this app.");
  mac.open(request.url);
  const notEmpty = (seen) => (seen.text === "" ? null : "The message box was not empty.");
  const box = waitFor(notEmpty);
  if (box.problem) return aborted(box.problem + " Nothing was pasted.");
  const isSameBox = (seen) => seen.pid === box.pid && mac.same(seen.element, box.element);

  const clipboard = mac.saveClipboard();
  let isPressed = false;
  try {
    mac.setClipboard(request.body);
    // Once more: another app can take long to give its part of the old clipboard.
    const now = look();
    const moved = now.problem || notEmpty(now) || (isSameBox(now) ? null : "The box changed.");
    if (moved) return aborted(moved + " Nothing was pasted.");
    mac.pressPaste(box.pid);
    const problemOf = (seen) => {
      if (!isSameBox(seen)) return "Another message box had the keyboard after pasting.";
      return seen.text === plain(request.body)
        ? null
        : "The message box did not hold exactly the approved text after pasting.";
    };
    const pasted = waitFor(problemOf);
    // Once more: the user may have typed or gone elsewhere since that look.
    const last = pasted.problem ? pasted : look();
    const problem = last.problem || problemOf(last);
    if (problem)
      return aborted(problem + " Enter was not pressed; the text may still be in Discord's box.");
    isPressed = true;
    mac.pressEnter(box.pid);
    return { outcome: "submitted" };
  } catch (error) {
    // From the moment Enter may have gone out, only Discord can say that it did not.
    return isPressed
      ? { outcome: "submitted" }
      : aborted("The steps in Discord failed (" + error + "). Enter was not pressed.");
  } finally {
    try {
      mac.restoreClipboard(clipboard);
    } catch {
      // The outcome above counts more than the clipboard.
    }
  }
}

// oxlint-disable-next-line no-unused-vars -- called by the `run` that discordSend.ts appends.
function thisMac() {
  ObjC.import("AppKit");
  ObjC.import("ApplicationServices");
  ObjC.import("unistd");
  // As objects: an element that one of these gives cannot be handed to the next as a plain pointer.
  ObjC.bindFunction("AXUIElementCreateApplication", ["id", ["int"]]);
  ObjC.bindFunction("AXUIElementCopyAttributeValue", ["int", ["id", "id", "id *"]]);
  ObjC.bindFunction("AXUIElementSetAttributeValue", ["int", ["id", "id", "id"]]);
  ObjC.bindFunction("CFEqual", ["bool", ["id", "id"]]);
  const pasteboard = $.NSPasteboard.generalPasteboard;
  let asked = null;
  const attribute = (element, name) => {
    const value = Ref();
    return $.AXUIElementCopyAttributeValue(element, $(name), value) === 0 ? value[0] : null;
  };
  const text = (element, name) => {
    const value = attribute(element, name);
    const unwrapped = value === null ? null : ObjC.unwrap(value);
    return typeof unwrapped === "string" ? unwrapped : null;
  };
  const pageOf = (element) => {
    for (let node = element; node !== null; node = attribute(node, "AXParent")) {
      if (text(node, "AXRole") !== "AXWebArea") continue;
      const url = attribute(node, "AXURL");
      return url === null ? null : ObjC.unwrap(url.absoluteString);
    }
    return null;
  };
  /** To one process only, so nothing typed can land in another app. */
  const press = (pid, key, flags) => {
    for (const down of [true, false]) {
      const event = $.CGEventCreateKeyboardEvent(null, key, down);
      $.CGEventSetFlags(event, flags);
      $.CGEventPostToPid(pid, event);
    }
  };
  return {
    now: () => Date.now(),
    sleep: (ms) => $.NSThread.sleepForTimeInterval(ms / 1000),
    trusted: () => $.AXIsProcessTrusted(),
    /** The app that started this has quit or crashed. */
    isOrphan: () => $.getppid() === 1,
    open: (url) => $.NSWorkspace.sharedWorkspace.openURL($.NSURL.URLWithString(url)),
    front: () => {
      // The frontmost app is only kept up to date while the run loop turns.
      $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.01));
      const app = $.NSWorkspace.sharedWorkspace.frontmostApplication;
      return app.isNil()
        ? null
        : { bundleId: ObjC.unwrap(app.bundleIdentifier), pid: app.processIdentifier };
    },
    focused: (pid) => {
      const app = $.AXUIElementCreateApplication(pid);
      // An Electron app shows its page to Accessibility two seconds after it was asked to. Asking
      // again starts those seconds anew. It takes no kCFBooleanTrue from here.
      if (asked !== pid) {
        const answer = $.AXUIElementSetAttributeValue(app, $("AXManualAccessibility"), $(true));
        // One that is still starting does not take it.
        if (answer === 0) asked = pid;
      }
      const element = attribute(app, "AXFocusedUIElement");
      if (element === null) return null;
      const names = ["AXDescription", "AXTitle", "AXPlaceholderValue"];
      return {
        element,
        role: text(element, "AXRole"),
        names: names.map((name) => text(element, name)).filter((name) => name !== null),
        text: text(element, "AXValue"),
        page: pageOf(element),
      };
    },
    hasFocus: (pid, element) => {
      const now = attribute($.AXUIElementCreateApplication(pid), "AXFocusedUIElement");
      return now !== null && $.CFEqual(now, element);
    },
    same: (a, b) => $.CFEqual(a, b),
    saveClipboard: () => {
      const items = pasteboard.pasteboardItems;
      const saved = [];
      for (let i = 0; !items.isNil() && i < items.count; i++) {
        const item = items.objectAtIndex(i);
        const copy = $.NSPasteboardItem.alloc.init;
        for (let t = 0; t < item.types.count; t++) {
          const type = item.types.objectAtIndex(t);
          const data = item.dataForType(type);
          if (!data.isNil()) copy.setDataForType(data, type);
        }
        saved.push(copy);
      }
      return saved;
    },
    setClipboard: (value) => {
      void pasteboard.clearContents;
      pasteboard.setStringForType($(value), $.NSPasteboardTypeString);
    },
    restoreClipboard: (saved) => {
      void pasteboard.clearContents;
      if (saved.length > 0) pasteboard.writeObjects($(saved));
    },
    pressPaste: (pid) => press(pid, 0x09, $.kCGEventFlagMaskCommand),
    pressEnter: (pid) => press(pid, 0x24, 0),
  };
}
