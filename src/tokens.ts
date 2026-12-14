import { Tiktoken } from "js-tiktoken/lite";
import o200k from "js-tiktoken/ranks/o200k_base";

export const TOKENIZER_NAME = "o200k_base via js-tiktoken (approximation; not the Claude tokenizer)";

let encoder: Tiktoken | undefined;

/** Spec section 9.1. */
export function countTokens(text: string): number {
  if (text === "") return 0;
  encoder ??= new Tiktoken(o200k);
  return encoder.encode(text, [], []).length;
}
