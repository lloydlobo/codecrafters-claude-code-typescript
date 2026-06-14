import OpenAI from "openai";
import type {
	ChatCompletionMessageParam,
	ChatCompletionTool,
} from "openai/resources";
import pino from "pino";

// NOTE: Logging to stdout breaks test. Redirect to stderr.
const log = pino(
	{
		level: process.env.LOG_LEVEL ?? "info",
	},
	pino.destination(2), // fd 2 = stderr
);

async function main() {
	const [, , flag, prompt] = process.argv;
	const apiKey = process.env.OPENROUTER_API_KEY;
	const baseURL =
		process.env.OPENROUTER_BASE_URL ?? "https://openrouter.ai/api/v1";

	if (!apiKey) {
		throw new Error("OPENROUTER_API_KEY is not set");
	}
	if (flag !== "-p" || !prompt) {
		throw new Error("error: -p flag is required");
	}

	const client = new OpenAI({ apiKey: apiKey, baseURL: baseURL });

	const model = process.env.OPENROUTER_MODEL ?? "anthropic/claude-haiku-4.5";
	log.info({ model, baseURL, promptLength: prompt.length }, "request start");

	const messages: Array<ChatCompletionMessageParam> = [
		{ role: "system", content: `You are model: ${model}` },
		{ role: "user", content: prompt },
	];
	const tools: Array<ChatCompletionTool> = [
		{
			type: "function",
			function: {
				name: "Read",
				description: "Read and return the contents of a file",
				parameters: {
					type: "object",
					properties: {
						file_path: {
							type: "string",
							description: "The path to the file to read",
						},
					},
					required: ["file_path"],
				},
			},
		},
	];

	while (true) {
		const response = await client.chat.completions.create({
			model,
			max_completion_tokens: 7000,
			messages,
			tools,
		});
		if (!response.choices?.length) throw new Error("no choices in response");

		const choice = response.choices[0];
		const message = choice.message;

		messages.push({
			role: "assistant",
			content: message.content ?? null,
			...(message.tool_calls ? { tool_calls: message.tool_calls } : {}),
		});

		log.info(
			{
				finishReason: choice.finish_reason,
				usage: response.usage,
				toolCalls: message.tool_calls?.length ?? 0,
			},
			"request complete",
		);

		if (message.tool_calls?.length) {
			for (const toolCall of message.tool_calls) {
				if (toolCall.type === "function") {
					const fnName = toolCall.function.name;
					const args = JSON.parse(toolCall.function.arguments);
					if (fnName === "Read") {
						const filePath = args.file_path;
						const contents = await Bun.file(filePath).text();
						messages.push({
							role: "tool",
							tool_call_id: toolCall.id,
							content: contents,
						});
					}
				}
			}
			continue;
		}

		if (message.content) {
			process.stdout.write(message.content);
			process.stdout.write("\n");
		}
		break;
	}
}

main().catch((err) => {
	log.error({ err }, "fatal");
	process.exit(1);
});
