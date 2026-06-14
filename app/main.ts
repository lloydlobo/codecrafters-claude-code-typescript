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

type ReadArgs = {
	file_path: string;
};

type WriteArgs = {
	file_path: string;
	content: string;
};

type BashArgs = {
	command: string;
};

async function main() {
	const [, , flag, prompt] = process.argv;

	if (flag !== "-p" || !prompt) {
		throw new Error("error: -p flag is required");
	}

	const {
		OPENROUTER_API_KEY: apiKey,
		OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1",
		OPENROUTER_MODEL: model = "anthropic/claude-haiku-4.5",
	} = process.env;

	if (!apiKey) {
		throw new Error("OPENROUTER_API_KEY is not set");
	}

	const client = new OpenAI({ apiKey: apiKey, baseURL: OPENROUTER_BASE_URL });

	log.info(
		{ model, baseUrl: OPENROUTER_BASE_URL, promptLength: prompt.length },
		"request start",
	);

	const messages: Array<ChatCompletionMessageParam> = [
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
		{
			type: "function",
			function: {
				name: "Write",
				description: "Write content to a file",
				parameters: {
					type: "object",
					required: ["file_path", "content"],
					properties: {
						file_path: {
							type: "string",
							description: "The path of the file to write to",
						},
						content: {
							type: "string",
							description: "The content to write to the file",
						},
					},
				},
			},
		},
		{
			type: "function",
			function: {
				name: "Bash",
				description: "Execute a shell command",
				parameters: {
					type: "object",
					required: ["command"],
					properties: {
						command: {
							type: "string",
							description: "The command to execute",
						},
					},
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
				if (toolCall.type !== "function") continue;

				let result: string;
				try {
					switch (toolCall.function.name) {
						case "Read": {
							const { file_path: path } = JSON.parse(
								toolCall.function.arguments,
							) as ReadArgs;

							result = await Bun.file(path).text();
							break;
						}
						case "Write": {
							const { file_path: destination, content: input } = JSON.parse(
								toolCall.function.arguments,
							) as WriteArgs;

							await Bun.write(destination, input);
							result = `Wrote file: ${destination}`;
							break;
						}
						case "Bash": {
							const { command } = JSON.parse(
								toolCall.function.arguments,
							) as BashArgs;

							// sh -c is required because the model will send a shell command string like:
							//     rm README_old.md
							const proc = Bun.spawn({
								cmd: ["sh", "-c", command],
								stdout: "pipe",
								stderr: "pipe",
							});

							const [stdout, stderr, exitCode] = await Promise.all([
								new Response(proc.stdout).text(),
								new Response(proc.stderr).text(),
								proc.exited, // returns the exit code.
							]);

							result =
								exitCode === 0
									? stdout || "Command executed successfully"
									: stderr || `Command failed with exit code ${exitCode}`;
							break;
						}
						default:
							result = `Unknown tool: ${toolCall.function.name}`;
							break;
					}
				} catch (err) {
					result = `Tool execution failed: ${String(err)}`;
				}

				messages.push({
					role: "tool",
					tool_call_id: toolCall.id,
					content: result,
				});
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
