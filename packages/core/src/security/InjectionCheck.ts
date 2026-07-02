// InjectionCheck — detect command injection patterns in Bash commands
// Ported from open-claude-code permissions/injection-check.mjs
// Augmented with CC tree-sitter AST parity (22-validator coverage where possible in regex)

export function checkInjection(command: string): { safe: boolean; reason?: string } {
  const trimmed = command.trim();

  // Backtick command substitution
  if (/`[^`]+`/.test(trimmed)) {
    if (!trimmed.startsWith('echo') && !trimmed.startsWith('printf')) {
      return { safe: false, reason: 'Command contains backtick substitution' };
    }
  }

  // $() command substitution
  if (/\$\(.+\)/.test(trimmed)) {
    return { safe: false, reason: 'Command contains $(...) substitution' };
  }

  // ${} with command execution
  if (/\$\{.*[;|&].*\}/.test(trimmed)) {
    return { safe: false, reason: 'Command contains ${} with potential execution' };
  }

  // Dangerous redirects to block devices
  if (/>\s*\/dev\/sd[a-z]/.test(trimmed) || />\s*\/dev\/nvme/.test(trimmed) || />\s*\/dev\/mmcblk/.test(trimmed)) {
    return { safe: false, reason: 'Command redirects to block device' };
  }

  // dd writing directly to block devices (of=/dev/sda pattern, CC tree-sitter parity)
  if (/\bdd\b.*\bof=\/dev\/(sd[a-z]|nvme|mmcblk)/.test(trimmed)) {
    return { safe: false, reason: 'dd writing to block device' };
  }

  // Pipe to bash/sh for nested execution
  if (/\|\s*(ba)?sh\b/.test(trimmed)) {
    return { safe: false, reason: 'Command pipes to shell for nested execution' };
  }

  // Semicolon-separated commands with dangerous patterns
  const parts = trimmed.split(';').map(p => p.trim());
  if (parts.length > 1) {
    for (const part of parts.slice(1)) {
      if (/^curl\b/.test(part) && /\|/.test(part)) {
        return { safe: false, reason: 'curl piped to another command after semicolon' };
      }
      if (/^wget\b/.test(part) && /-O\s*-\s*\|/.test(part)) {
        return { safe: false, reason: 'wget piped to another command after semicolon' };
      }
    }
  }

  // Base64 decode + eval
  if (/base64\s.*\|\s*(ba)?sh\b/.test(trimmed) || /eval\s+\$\(/.test(trimmed)) {
    return { safe: false, reason: 'Command contains base64 decode piped to shell or eval' };
  }

  // Fork bomb
  if (/:\(\)\s*\{\s*:\s*\|\s*:.*\}\s*;/.test(trimmed.replace(/\s+/g, ' '))) {
    return { safe: false, reason: 'Command contains fork bomb pattern' };
  }

  // ── CC tree-sitter parity additions ───────────────────────────

  // Heredoc with shell execution (tree-sitter catches heredoc bodies)
  if (/\b(ba)?sh\b.*<<\s*['"]?\w+/.test(trimmed) || /<<<\s*"\$\(/.test(trimmed)) {
    return { safe: false, reason: 'Heredoc with shell execution' };
  }

  // ANSI-C quoting with hex escapes ($'\xHH' — encoding evasion)
  if (/\$'\\x[0-9a-f]{2}/i.test(trimmed)) {
    return { safe: false, reason: 'ANSI-C quoted hex escape (potential encoding evasion)' };
  }

  // Process substitution <(...) — executes command in subshell via fd
  // Match <( but not <<( (heredoc) and not pipe groups
  if (/[^<]\s*<\s*\(.+\)/.test(trimmed)) {
    return { safe: false, reason: 'Process substitution <(...) executes command in subshell' };
  }

  // Pipe to xargs (arbitrary command execution from piped input)
  if (/\|\s*xargs\s+/.test(trimmed)) {
    return { safe: false, reason: 'Pipe to xargs enables arbitrary command execution' };
  }

  // find -exec (executes arbitrary command on matched files)
  if (/\bfind\b.*-exec\b/.test(trimmed)) {
    return { safe: false, reason: 'find -exec can execute arbitrary commands' };
  }

  // Python/Ruby one-liner bypass (runs shell commands via runtime)
  if (/\bpython3?\s+-c\b.*\b(?:os\.system|subprocess|os\.popen|__import__\('os'\))/.test(trimmed) ||
      /\bruby\s+-e\b.*\b(?:system|exec|`|%x)/.test(trimmed)) {
    return { safe: false, reason: 'Runtime one-liner bypass via os.system/subprocess/system' };
  }

  // Environment variable poisoning (PATH, LD_PRELOAD, LD_LIBRARY_PATH, PYTHONPATH)
  // Matches VAR=value command — env assignment followed by another token
  if (/\b(PATH|LD_PRELOAD|PYTHONPATH)\s*=\s*\S+\s+\S+/.test(trimmed) ||
      /\bLD_LIBRARY_PATH\s*=\s*\/tmp/.test(trimmed)) {
    return { safe: false, reason: 'Environment variable poisoning attempt' };
  }

  // Newline-separated commands (CC catches via AST, we catch via literal \n in command string)
  const lines = trimmed.split(/\n/);
  if (lines.length > 1) {
    for (const line of lines) {
      const trimmedLine = line.trim();
      if (!trimmedLine) continue;
      if (/\|\s*(ba)?sh\b/.test(trimmedLine)) {
        return { safe: false, reason: 'Newline-separated pipe-to-shell' };
      }
      if (/\brm\s+-rf\s+\//.test(trimmedLine) ||
          /\bcurl\b.*\|/.test(trimmedLine) ||
          /\bwget\b.*\|/.test(trimmedLine)) {
        return { safe: false, reason: 'Newline-separated dangerous command' };
      }
    }
  }

  return { safe: true };
}
