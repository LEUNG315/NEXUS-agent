import type { ToolManifest, ToolResult } from '@nexus-ai/shared';

interface AskUserQuestionInput {
  question: string;
  header: string;
  options: Array<{ label: string; description: string }>;
  multiSelect?: boolean;
}

const MAX_QUESTIONS = 4;

export const askUserQuestionTool: ToolManifest = {
  definition: {
    name: 'ask-user-question',
    description:
      'Ask the user one or more questions with predefined options. Use this when the AI needs clarification or a decision before proceeding. Each question can have multiple options (single or multi-select). The UI layer presents the questions and collects the user response.',
    parameters: {
      type: 'object',
      properties: {
        questions: {
          type: 'array',
          description:
            'Array of questions to present to the user (max 4). Each question is an object with: question (string, the text to display), header (string, max 12 chars, displayed as a chip/tag), options (array of {label: string, description: string}), and optional multiSelect (boolean, default false).',
        },
      },
      required: ['questions'],
    },
    requiresConfirmation: false,
  },
  permission: 'allow',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const questionsRaw = args.questions;

    if (!Array.isArray(questionsRaw) || questionsRaw.length === 0) {
      return {
        toolCallId: '',
        output: '',
        error:
          'Missing required argument: questions must be a non-empty array (max 4 questions)',
      };
    }

    if (questionsRaw.length > MAX_QUESTIONS) {
      return {
        toolCallId: '',
        output: '',
        error: `Too many questions: ${questionsRaw.length}. Maximum is ${MAX_QUESTIONS}.`,
      };
    }

    const questions: AskUserQuestionInput[] = [];

    for (let i = 0; i < questionsRaw.length; i++) {
      const q = questionsRaw[i] as Record<string, unknown>;

      const question = String(q.question ?? '').trim();
      if (!question) {
        return {
          toolCallId: '',
          output: '',
          error: `Question at index ${i} is missing required field: question`,
        };
      }

      const header = String(q.header ?? '').trim();
      if (!header) {
        return {
          toolCallId: '',
          output: '',
          error: `Question at index ${i} is missing required field: header`,
        };
      }

      if (header.length > 12) {
        return {
          toolCallId: '',
          output: '',
          error: `Question at index ${i} has a header longer than 12 characters: "${header}"`,
        };
      }

      const options = q.options;
      if (!Array.isArray(options) || options.length === 0) {
        return {
          toolCallId: '',
          output: '',
          error: `Question at index ${i} is missing required field: options must be a non-empty array`,
        };
      }

      const parsedOptions: Array<{ label: string; description: string }> = [];

      for (let j = 0; j < options.length; j++) {
        const opt = options[j] as Record<string, unknown>;
        const label = String(opt.label ?? '').trim();
        if (!label) {
          return {
            toolCallId: '',
            output: '',
            error: `Question ${i}, option ${j} is missing required field: label`,
          };
        }
        parsedOptions.push({
          label,
          description: String(opt.description ?? ''),
        });
      }

      const multiSelect = q.multiSelect === true;

      questions.push({
        question,
        header,
        options: parsedOptions,
        multiSelect,
      });
    }

    // This tool cannot be fulfilled automatically — it requires user interaction.
    // Return a structured response indicating the questions need to be presented.
    // The actual user response collection happens at the CLI/UI layer.
    return {
      toolCallId: '',
      output: JSON.stringify({
        status: 'pending_user_input',
        message:
          'These questions require user input. The UI layer should present them and collect responses.',
        questions: questions.map((q) => ({
          question: q.question,
          header: q.header,
          options: q.options.map((o) => ({
            label: o.label,
            description: o.description,
          })),
          multiSelect: q.multiSelect ?? false,
        })),
      }),
    };
  },
};
