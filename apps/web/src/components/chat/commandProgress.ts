export interface CommandProgress {
  readonly percent?: number | undefined;
  readonly detail?: string | undefined;
  readonly latest?: string;
}

const percent = (value: string) => Math.max(0, Math.min(100, Number(value)));

/** Read carriage-return status updates as well as ordinary output lines. */
export function commandProgress(output: string, command: string): CommandProgress {
  const lines = output.slice(-32768).replace(/\x1b\[[0-?]*[ -/]*[@-~]/gu, "").split(/[\r\n]+/u);
  let latest: string | undefined;
  for (const raw of lines.reverse()) {
    const line = raw.trim();
    if (!line) continue;
    latest ??= line;
    const explicit = /^PROGRESS\s+(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)(?:\s+(.*))?$/u.exec(line);
    if (explicit && Number(explicit[2]) > 0) {
      return {
        percent: percent(String((100 * Number(explicit[1])) / Number(explicit[2]))),
        detail: [`${explicit[1]}/${explicit[2]}`, explicit[3]].filter(Boolean).join(" · "),
      };
    }
    const rsync = /^([\d,.]+)(?:B)?\s+(\d+)%\s+(\S+\/s)\s+([\d:]+)/u.exec(line);
    if (rsync) return { percent: percent(rsync[2]!), detail: `${rsync[1]} B · ${rsync[3]} · ${rsync[4]} remaining` };

    if (/\bcurl\b/u.test(command)) {
      const meter = /^(\d+)\s+(\S+)\s+\d+\s+(\S+)\s+\d+\s+\S+\s+(\S+)\s+\S+\s+\S+\s+\S+\s+(?:(\S+)\s+)?(\S+)$/u.exec(line);
      if (meter) {
        const [, value, total, done, rate, eta] = meter;
        return { percent: total === "0" ? undefined : percent(value!), detail: [
          total === "0" ? `${done} transferred` : `${done}/${total} transferred`,
          `${rate}/s`,
          eta === undefined || eta === "--:--:--" ? null : `${eta} remaining`,
        ].filter(Boolean).join(" · ") };
      }
      const bar = /#+\s+(\d+(?:\.\d+)?)%$/u.exec(line);
      if (bar) return { percent: percent(bar[1]!) };
    }

    const dd = /^([\d,]+) bytes .*?copied, .*?,\s*(.+\/s)$/u.exec(line);
    if (dd) return { detail: `${dd[1]} B · ${dd[2]}` };

    if (/\b(?:pv|wget|pip[\d.]*|npm|cargo|huggingface-cli|hf)\b/u.test(command)) {
      const amount = /(\d+(?:\.\d+)?\s*[KMGT]i?B)\s*\/\s*(\d+(?:\.\d+)?\s*[KMGT]i?B)/u.exec(line);
      const value = /(\d+(?:\.\d+)?)%/u.exec(line)?.[1];
      const rate = /\d+(?:\.\d+)?\s*(?:[KMGT](?:i?B)?|B)\/s\b/u.exec(line)?.[0];
      const eta = /(?:ETA|eta|in)\s+([\d:]+[hms]?)/u.exec(line)?.[1];
      if (amount || value || rate)
        return {
          percent: value === undefined ? undefined : percent(value),
          detail: [amount?.[0], rate, eta && `${eta} remaining`].filter(Boolean).join(" · ") || line,
        };
    }
  }
  return latest ? { latest } : {};
}
