export const PROVIDER_META = {
  openai:     { type: "oai",       base: "https://api.openai.com/v1" },
  anthropic:  { type: "anthropic", base: "https://api.anthropic.com" },
  gemini:     { type: "gemini",    base: "https://generativelanguage.googleapis.com/v1beta" },
  deepseek:   { type: "oai",       base: "https://api.deepseek.com" },
  openrouter: { type: "oai",       base: "https://openrouter.ai/api/v1" },
  xai:        { type: "oai",       base: "https://api.x.ai/v1" },
  mistral:    { type: "oai",       base: "https://api.mistral.ai/v1" },
  groq:       { type: "oai",       base: "https://api.groq.com/openai/v1" }
};

export const STREAM_USAGE_PROVS = new Set(["openai", "deepseek", "openrouter", "groq", "xai", "mistral"]);
