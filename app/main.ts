import OpenAI from "openai";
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

	const response = await client.chat.completions.create({
		model: model,
		max_tokens: 7000,
		messages: [
			{ role: "system", content: `You are model: ${model}` },
			{ role: "user", content: prompt },
		],
		tools: [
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
		],
	});

	if (!response.choices?.length) throw new Error("no choices in response");

	const choice = response.choices[0];
	log.info(
		{
			finishReason: choice.finish_reason,
			usage: response.usage,
			toolCalls: choice.message.tool_calls?.length ?? 0,
		},
		"request complete",
	);

	const toolCalls = choice.message.tool_calls;
	if (toolCalls?.length) {
		const toolCall = toolCalls[0];
		
		if (toolCall.type === "function" && toolCall.function.name === "Read") {
			const functionArguments = JSON.parse(toolCall.function.arguments);
			const filePath = functionArguments.file_path;
			const fileContents = await Bun.file(filePath).text();
			process.stdout.write(fileContents);
		} else {
			console.error("No tool calls found for this command", toolCalls);
		}
	} else {
		console.log(choice.message.content);
	}
}

main();
