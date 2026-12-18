import type { CommandOutputView } from "@t3tools/client-runtime/state/command-output";
import type { EnvironmentId, ThreadId, TurnItemId } from "@t3tools/contracts";

import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { commandProgress, type CommandProgress } from "./commandProgress";
import { useCommandOutputStreaming } from "./CommandOutputPanel";

interface Props {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly itemId?: TurnItemId | undefined;
  readonly command: string;
}

function ProgressMeter({ progress }: { readonly progress: CommandProgress }) {
  const { percent, detail, latest } = progress;
  return (
    <span className="inline-flex max-w-full min-w-0 items-center gap-2 text-xs text-muted-foreground">
      <progress
        aria-label="Background command progress"
        className="h-1.5 w-20 shrink-0 accent-primary"
        max={100}
        value={percent}
      />
      {percent === undefined ? null : <span className="tabular-nums">{Math.round(percent)}%</span>}
      <span className="truncate" title={detail ?? latest}>{detail ?? latest}</span>
    </span>
  );
}

function StreamingProgress(props: Props & { readonly itemId: TurnItemId }) {
  const { data } = useEnvironmentQuery<CommandOutputView, unknown>(
    orchestrationEnvironment.v2.commandOutput({
      environmentId: props.environmentId,
      input: { threadId: props.threadId, itemId: props.itemId },
    }),
  );
  return <ProgressMeter progress={commandProgress(data?.output.text ?? "", props.command)} />;
}

export function BackgroundCommandProgress(props: Props) {
  const streams = useCommandOutputStreaming(props.environmentId);
  return streams && props.itemId ? (
    <StreamingProgress {...props} itemId={props.itemId} />
  ) : (
    <ProgressMeter progress={{}} />
  );
}
