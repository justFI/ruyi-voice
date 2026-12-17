const assert = require("node:assert/strict");
const test = require("node:test");

const { normalizeShortcut, validate, tool } = require("../app/commands");
const ChatCompletions = require("../app/chat-completions");
const { Magpie } = require("../app/magpie");
const { DeepSeek } = require("../app/deepseek");
const { chord } = require("../app/linux");

test("normalizeShortcut maps macOS and non-macOS aliases, trims whitespace, and rejects invalid chords with descriptive errors", () => {
  // macOS: cmd/command/⌘ -> primary
  assert.equal(normalizeShortcut("cmd+opt+f", "darwin"), "primary+alt+f");
  assert.equal(
    normalizeShortcut("Command + Shift + F", "darwin"),
    "primary+shift+f",
  );
  assert.equal(normalizeShortcut("⌘ + ⌥ + f", "darwin"), "primary+alt+f");
  assert.equal(normalizeShortcut("option+esc", "darwin"), "alt+escape");
  assert.equal(
    normalizeShortcut("primary+alt+return", "darwin"),
    "primary+alt+enter",
  );
  assert.equal(normalizeShortcut("control + spacebar", "darwin"), "ctrl+space");
  assert.equal(normalizeShortcut("ctrl + del", "darwin"), "ctrl+delete");
  assert.equal(normalizeShortcut("forwarddelete", "darwin"), "delete");
  assert.equal(normalizeShortcut("pgup", "darwin"), "pageup");
  assert.equal(normalizeShortcut("PGDN", "darwin"), "pagedown");
  assert.equal(normalizeShortcut("meta", "darwin"), "meta");

  // Non-macOS: cmd/command/⌘ -> meta (preserves OS semantics)
  assert.equal(normalizeShortcut("cmd+opt+f", "linux"), "meta+alt+f");
  assert.equal(normalizeShortcut("command+shift+f", "win32"), "meta+shift+f");
  assert.deepEqual(chord("control + opt + pgup"), {
    mods: ["ctrl", "alt"],
    key: "Prior",
  });

  // Invalid strings throw descriptive errors listing valid modifiers & keys
  for (const bad of [
    "",
    "   ",
    "alt+",
    "fn+f",
    "cmd+maximize",
    "a+b",
    "ctrl+shift",
    "ctrl+--help",
  ]) {
    assert.throws(
      () => normalizeShortcut(bad, "darwin"),
      (err) => {
        assert.match(err.message, /Unsupported shortcut/);
        assert.match(err.message, /primary, ctrl, alt, shift, meta/);
        assert.match(err.message, /cmd\/command\/opt\/option/);
        assert.match(err.message, /f1-f12/);
        return true;
      },
      `expected "${bad}" to throw descriptive error`,
    );
  }
});

test("validate normalizes press aliases and rejects unknown shortcuts with guidance", () => {
  const normalized = validate(
    [{ action: "press", text: "Command + Option + Return" }],
    "darwin",
  );
  assert.equal(normalized[0].text, "primary+alt+enter");

  assert.throws(
    () => validate([{ action: "press", text: "fn+f" }], "darwin"),
    /Unsupported shortcut.*primary, ctrl, alt, shift, meta/,
  );

  assert.match(
    tool.description,
    /primary\/ctrl\/alt\/shift\/meta|primary, ctrl, alt, shift, meta/,
  );
  assert.match(DeepSeek.extraInstructions, /f1-f12/);
  assert.match(Magpie.extraInstructions, /f1-f12/);
});

class PlainChatProvider extends ChatCompletions {
  static label = "PlainProvider";
  static endpoint = "http://127.0.0.1:1/v1/chat/completions";
  // Intentionally does NOT set retryValidation = true
}

test("provider without retryValidation recovers from invalid press shortcut via tool feedback and completes task", async () => {
  const seen = [];
  const actions = [];
  const replies = [];
  const errors = [];

  const responses = [
    // Round 1: model emits unsupported shortcut ("fn+f")
    {
      choices: [
        {
          message: {
            role: "assistant",
            content: "",
            tool_calls: [
              {
                id: "call_bad_shortcut",
                type: "function",
                function: {
                  name: "desktop",
                  arguments: JSON.stringify({
                    doing: "正在最大化 Chrome 窗口",
                    steps: [{ action: "press", text: "fn+f" }],
                  }),
                },
              },
            ],
          },
        },
      ],
    },
    // Round 2: after tool error reply, model switches to valid shortcut ("ctrl+cmd+f")
    {
      choices: [
        {
          message: {
            role: "assistant",
            content: "",
            tool_calls: [
              {
                id: "call_good_shortcut",
                type: "function",
                function: {
                  name: "desktop",
                  arguments: JSON.stringify({
                    doing: "正在最大化 Chrome 窗口",
                    steps: [{ action: "press", text: "ctrl+primary+f" }],
                  }),
                },
              },
            ],
          },
        },
      ],
    },
    // Round 3: task finishes cleanly
    {
      choices: [
        {
          message: { role: "assistant", content: "已最大化 Chrome 窗口。" },
        },
      ],
    },
  ];

  const client = new PlainChatProvider(
    "",
    {
      model: "test-model",
      preferences: "",
      language: "zh-Hans",
      arm() {},
      cancel() {},
      status() {},
      trace() {},
      frame: async () => "data:image/jpeg;base64,SCREEN",
      act: async (steps) => {
        actions.push(steps);
        return "Executed";
      },
      done: (msg) => replies.push(msg),
      error: (err) => errors.push(err),
    },
    async (_, init) => {
      seen.push(JSON.parse(init.body));
      return new Response(JSON.stringify(responses.shift()), { status: 200 });
    },
  );

  await client.ask("帮我最大化 Chrome 窗口");
  assert.deepEqual(errors, []);
  assert.deepEqual(replies, ["已最大化 Chrome 窗口。"]);
  assert.deepEqual(actions, [[{ action: "press", text: "ctrl+primary+f" }]]);

  // Verify round 2 received role=tool feedback containing the shortcut guidance
  const toolFeedback = seen[1].messages.find(
    (m) => m.role === "tool" && m.tool_call_id === "call_bad_shortcut",
  );
  assert.ok(toolFeedback);
  assert.match(toolFeedback.content, /Unsupported shortcut/);
  assert.match(toolFeedback.content, /primary, ctrl, alt, shift, meta/);
  client.close();
});

test("act() execution errors are returned as recoverable tool replies and stop after reaching error cap", async () => {
  // 1. Recoverable act() error succeeds on retry (tested on Magpie and PlainChatProvider)
  for (const makeClient of [
    (cb, req) =>
      new Magpie("", { ...cb, magpieUrl: "http://127.0.0.1:3425/v1" }, req),
    (cb, req) => new PlainChatProvider("", cb, req),
  ]) {
    const seen = [];
    const replies = [];
    const errors = [];
    let actCalls = 0;

    const responses = [
      {
        choices: [
          {
            message: {
              role: "assistant",
              content: "",
              tool_calls: [
                {
                  id: "c1",
                  type: "function",
                  function: {
                    name: "desktop",
                    arguments: JSON.stringify({
                      steps: [{ action: "press", text: "ctrl+primary+f" }],
                    }),
                  },
                },
              ],
            },
          },
        ],
      },
      {
        choices: [
          {
            message: {
              role: "assistant",
              content: "",
              tool_calls: [
                {
                  id: "c2",
                  type: "function",
                  function: {
                    name: "desktop",
                    arguments: JSON.stringify({
                      steps: [{ action: "click", x: 100, y: 80 }],
                    }),
                  },
                },
              ],
            },
          },
        ],
      },
      {
        choices: [
          { message: { role: "assistant", content: "已通过点击最大化。" } },
        ],
      },
    ];

    const client = makeClient(
      {
        model: "test-model",
        preferences: "",
        language: "zh-Hans",
        arm() {},
        cancel() {},
        status() {},
        trace() {},
        frame: async () => "data:image/jpeg;base64,SCREEN",
        act: async () => {
          actCalls++;
          if (actCalls === 1) throw Error("Unsupported shortcut");
          return "Executed";
        },
        done: (msg) => replies.push(msg),
        error: (err) => errors.push(err),
      },
      async (_, init) => {
        seen.push(JSON.parse(init.body));
        return new Response(JSON.stringify(responses.shift()), { status: 200 });
      },
    );

    await client.ask("帮我最大化 Chrome 窗口");
    assert.deepEqual(errors, []);
    assert.deepEqual(replies, ["已通过点击最大化。"]);
    const toolMsg = seen[1].messages.find(
      (m) => m.role === "tool" && m.tool_call_id === "c1",
    );
    assert.ok(toolMsg);
    assert.match(
      toolMsg.content,
      /Desktop action failed \(Unsupported shortcut\)/,
    );
    client.close();
  }

  // 2. Repeated tool errors hit cumulative cap (3) and terminate cleanly
  {
    const errors = [];
    let reqCount = 0;
    const client = new PlainChatProvider(
      "",
      {
        model: "test-model",
        preferences: "",
        language: "zh-Hans",
        arm() {},
        cancel() {},
        status() {},
        trace() {},
        frame: async () => "data:image/jpeg;base64,SCREEN",
        act: async () => {
          throw Error("Unsupported shortcut");
        },
        done: () =>
          assert.fail("should not finish when tool errors exceed cap"),
        error: (err) => errors.push(err),
      },
      async () => {
        reqCount++;
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: "",
                  tool_calls: [
                    {
                      id: "bad_" + reqCount,
                      type: "function",
                      function: {
                        name: "desktop",
                        arguments: JSON.stringify({
                          steps: [{ action: "press", text: "escape" }],
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        );
      },
    );

    await client.ask("帮我点最大化");
    assert.equal(reqCount, 3, "should terminate on 3rd cumulative tool error");
    assert.equal(errors.length, 1);
    assert.match(errors[0], /Unsupported shortcut/);
    client.close();
  }

  // 3. Fatal errors (Cancelled / timeout) terminate immediately without retrying
  {
    const errors = [];
    let reqCount = 0;
    const client = new PlainChatProvider(
      "",
      {
        model: "test-model",
        preferences: "",
        language: "zh-Hans",
        arm() {},
        cancel() {},
        status() {},
        trace() {},
        frame: async () => "data:image/jpeg;base64,SCREEN",
        act: async () => {
          throw Error("Cancelled");
        },
        done: () => assert.fail("fatal error must not finish"),
        error: (err) => errors.push(err),
      },
      async () => {
        reqCount++;
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: "",
                  tool_calls: [
                    {
                      id: "c_cancel",
                      type: "function",
                      function: {
                        name: "desktop",
                        arguments: JSON.stringify({
                          steps: [{ action: "click", x: 100, y: 100 }],
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        );
      },
    );

    await client.ask("帮我点一下按钮");
    assert.equal(
      reqCount,
      1,
      "fatal Cancelled error must terminate immediately",
    );
    assert.deepEqual(errors, ["Cancelled"]);
    client.close();
  }
});
