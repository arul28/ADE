import type * as DroidSdkTypes from "@factory/droid-sdk";
import type { DroidSdkAskUserRequest } from "./droidSdkProtocol";

// Droid's ask-user payload (`AskUserQuestion`, @factory/droid-sdk 0.11) has
// `topic`, `question`, `options: string[]` and an optional
// `optionDescriptions: string[]` index-aligned with `options` (what choosing
// each option means). There is no multiSelect and no default-value field. We
// trim display labels, but keep raw option strings as values because Droid
// expects exact answer text.
export function summarizeDroidAskUser(params: DroidSdkTypes.AskUserRequestParams): DroidSdkAskUserRequest {
  const questions = (params.questions ?? []).map((question, index) => {
    const topic = typeof question.topic === "string" ? question.topic.trim() : "";
    const descriptions = Array.isArray(question.optionDescriptions) ? question.optionDescriptions : [];
    const options = (question.options ?? []).flatMap((option, optionIndex) => {
      if (typeof option !== "string" || !option.trim().length) return [];
      // Read by the option's own index, before blank options are dropped.
      const description = descriptions[optionIndex];
      return [{
        label: option.trim() || option,
        value: option,
        ...(typeof description === "string" && description.trim().length ? { description: description.trim() } : {}),
      }];
    });
    return {
      id: `q_${question.index ?? index + 1}`,
      ...(topic.length ? { header: topic } : {}),
      question: question.question,
      ...(options.length ? { options } : {}),
    };
  });
  return {
    id: params.toolCallId || `droid-ask-user-${Date.now()}`,
    toolCallId: params.toolCallId,
    title: questions.length === 1 ? "Question from Droid" : "Questions from Droid",
    questions,
    raw: params,
  };
}
