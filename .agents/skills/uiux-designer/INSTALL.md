# Install UIUX Designer – Comprehensive Design Intelligence for Web & Mobile (Cross-Agent Guide)

Copy the `uiux-designer/` folder into your coding agent's skills directory.

## 1. Google Antigravity

- **Project-scoped (recommended)**: place `uiux-designer/` at `.agents/skills/uiux-designer/` in your repository root (verified against Antigravity CLI 1.5.21 and built-in `agy-customizations/SKILL.md`).
- **Global (machine-wide)**: place `uiux-designer/` at `~/.gemini/config/skills/uiux-designer/` (documented in built-in `agy-customizations/SKILL.md`; machine-global reload not live-tested in this build).

## 2. Claude Code

- **Project-scoped**: place `uiux-designer/` at `.claude/skills/uiux-designer/` (docs: https://code.claude.com/docs/en/skills).
- **Global**: place `uiux-designer/` at `~/.claude/skills/uiux-designer/` (docs: https://code.claude.com/docs/en/skills).

## 3. OpenAI Codex / Cursor (Not Locally Live-Tested)

- **OpenAI Codex**: place `uiux-designer/` at `.agents/skills/uiux-designer/` (docs: https://developers.openai.com/codex/skills; not locally live-tested by this package).
- **Cursor**: reference `uiux-designer/SKILL.md` from `.cursor/rules/` or `AGENTS.md` (not locally live-tested; confirm discovery path in Cursor docs: https://docs.cursor.com/context/rules).

## 4. Verify Installation (Read-Only)

Run `scripts/verify.sh` using the directory where you installed `uiux-designer`:

```bash
# Antigravity / Codex project install:
bash .agents/skills/uiux-designer/scripts/verify.sh

# Antigravity global install:
bash ~/.gemini/config/skills/uiux-designer/scripts/verify.sh

# Claude Code project install:
bash .claude/skills/uiux-designer/scripts/verify.sh

# Claude Code global install:
bash ~/.claude/skills/uiux-designer/scripts/verify.sh
```
