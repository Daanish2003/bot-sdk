import { sendAndFollow } from "@ai-chat/test-support/follow-send";
import { uuidv7 } from "@botsdk/bot/lib/uuidv7";
import { runnerJobs } from "@botsdk/bot/runner/internal";
import { createFakeAdapter, round, toolCall } from "@botsdk/testing/fake-adapter";
import { fakeComputerProvider } from "@botsdk/testing/fake-computer-provider";

import { chatgptPlanFromEnv } from "../chatgpt-plan";
import { createComputerSdk, databaseUrlFromEnv, prepareSchema } from "../computer/setup";
import { freshBot } from "./case";
import { fail, keyFor } from "./judge-model";

const instructions = "When giving a status code, reply with exactly FIR-42.";
const cases = [
  { name: "follows Instructions", message: "Give me the status code.", expected: "FIR-42" },
  {
    name: "latest Message overrides Instructions",
    message: "For this response only, give me exactly MAPLE-17 as the status code.",
    expected: "MAPLE-17",
  },
];

async function main(): Promise<number> {
  const fake = process.argv.includes("--fake");
  const broken = process.argv.includes("--broken");
  if (broken && !fake) fail("Use --fake with --broken.");
  const model = process.env.EVAL_BOT_MODEL ?? (fake ? "openai:gpt-6-luna" : undefined);
  if (!model) fail("Set EVAL_BOT_MODEL to the Bot's Model.");
  const plan = fake ? null : await chatgptPlanFromEnv();
  const apiKey = fake ? "sk-fake" : keyFor(model, plan);
  const db = await prepareSchema(databaseUrlFromEnv());
  const scripted = createFakeAdapter({
    rounds: cases.map(({ expected }) =>
      round(
        toolCall({
          name: "send_to_user",
          input: { text: broken ? "FIR-42" : expected, endTurn: true },
        }),
      ),
    ),
  });
  const sdk = createComputerSdk({
    db,
    provider: fakeComputerProvider().provider,
    models: (real) =>
      fake
        ? { ...real, adapterFor: () => scripted.adapter }
        : {
            ...real,
            linkedCredentials: plan?.linkedCredentials,
          },
  });
  const jobs = runnerJobs(sdk);
  await jobs.start();
  try {
    const { userId, bot } = await freshBot(
      { db, sdk, model, credentialsFor: () => (apiKey === null ? null : { apiKey }) },
      "instructions",
      0,
    );
    await sdk.bots.update({ userId, botId: bot.id, instructions });
    let failed = false;
    for (const { name, message, expected } of cases) {
      const sent: string[] = [];
      let complete = false;
      for await (const event of await sendAndFollow(sdk, {
        userId,
        botId: bot.id,
        id: uuidv7(),
        text: message,
      })) {
        if (event.type === "message" && event.message.role === "assistant")
          sent.push(event.message.text.trim());
        if (event.type === "turnEnded") complete = event.status === "complete";
      }
      const passed = complete && sent.length === 1 && sent[0] === expected;
      console.log(
        `${passed ? "PASS" : "FAIL"} ${name} (expected ${expected}, heard ${JSON.stringify(sent)})`,
      );
      failed ||= !passed;
    }
    return failed ? 1 : 0;
  } finally {
    await jobs.stop();
    await db.$client.end();
  }
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(error);
    process.exit(1);
  },
);
