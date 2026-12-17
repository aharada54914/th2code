import { useState, type ReactNode } from "react";
import { ArrowUp, ChevronDown, Mic, Monitor, Plus, RefreshCw } from "lucide-react";
import { Button } from "~/ui/button";
import { ComposerSurface, composerMainSurfaceClassName } from "../chat/ComposerSurface";
import { DraftHeroProjectHeading } from "./DraftHeroProjectHeading";

type Props = {
  project: string;
  picking: boolean;
  onProject: () => void;
  onTools: () => void;
  onProbe: () => void;
  probing: boolean;
  starting: boolean;
  recording: boolean;
  onStart: () => void;
  controls: ReactNode;
  context: ReactNode;
  guide: ReactNode;
  voice: ReactNode;
  children: ReactNode;
};

export function ChatComposer(props: Props) {
  const [mic, setMic] = useState(false);
  const name =
    props.project.split(/[\\/]/).filter(Boolean).at(-1) || props.project || "プロジェクトを選択";
  return (
    <div
      data-chat-composer-overlay="true"
      className="relative flex min-h-0 flex-1 flex-col overflow-y-auto before:basis-[max(7rem,calc(50%-5rem))] before:shrink-0 [@media(max-height:28rem)]:before:basis-14"
    >
      <div className="chat-composer-lane w-full shrink-0 pb-6">
        <div
          data-chat-composer-stack="true"
          className="group/composer-stack pointer-events-auto relative z-10 mx-auto w-full max-w-(--chat-content-max-width)"
        >
          <div className="absolute inset-x-0 bottom-full pb-4">
            <div className="mx-auto flex w-full max-w-5xl flex-col items-center">
              <DraftHeroProjectHeading projectName={props.project ? name : ""}>
                <button
                  id="project"
                  type="button"
                  title={props.project || name}
                  aria-label="プロジェクトを選択"
                  disabled={props.picking}
                  onClick={props.onProject}
                  className="pointer-events-auto inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1 border-b border-dotted border-muted-foreground/35 font-medium text-muted-foreground transition-colors hover:border-muted-foreground/60 hover:text-foreground focus-visible:rounded-sm focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <span className="truncate">{name}</span>
                  <ChevronDown className="size-4 shrink-0" />
                </button>
              </DraftHeroProjectHeading>
            </div>
          </div>
          <ComposerSurface.Shell contextRow>
            <ComposerSurface.Host>
              <div className="relative z-10">
                <div
                  data-chat-composer-main-surface="true"
                  data-inline-resting-controls="true"
                  className={composerMainSurfaceClassName()}
                >
                  <div
                    data-chat-composer-surface="true"
                    className="rounded-2xl transition-[background-color] duration-200"
                  >
                    <div
                      data-chat-composer-body="true"
                      className="relative px-4 pt-3.5 pb-2 sm:pt-4"
                    >
                      {props.children}
                      {mic && (
                        <div id="draft-voice" className="py-2 text-xs text-muted-foreground">
                          {props.voice}
                        </div>
                      )}
                    </div>
                    <div
                      data-chat-composer-footer="true"
                      className="flex min-w-0 flex-nowrap items-center overflow-visible px-2 pb-2"
                    >
                      <div className="me-2">
                        <Button
                          variant="ghost-muted"
                          size="icon-sm-pill"
                          aria-label="ツールと設定"
                          title="担当AI・ツールと設定"
                          onClick={props.onTools}
                        >
                          <Plus />
                        </Button>
                      </div>
                      <div
                        data-chat-composer-actions="right"
                        className="relative flex min-w-0 flex-1 flex-nowrap items-center justify-end gap-2"
                      >
                        <div
                          data-chat-composer-controls="footer"
                          className="relative flex min-w-0 flex-1 flex-wrap items-center justify-end gap-0.5"
                        >
                          {props.controls}
                        </div>
                        <Button
                          variant="ghost-muted"
                          size="icon-sm-pill"
                          aria-expanded={mic}
                          aria-label="音声入力"
                          title="音声入力"
                          disabled={props.recording}
                          onClick={() => setMic(!mic)}
                        >
                          <Mic />
                        </Button>
                        <Button
                          size="icon-sm-pill"
                          aria-label="この担当で実行開始"
                          title={props.starting ? "開始しています…" : "この担当で実行開始"}
                          aria-describedby="start-guide"
                          disabled={props.starting || props.recording}
                          onClick={props.onStart}
                        >
                          <ArrowUp />
                        </Button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </ComposerSurface.Host>
            <ComposerSurface.ContextStrip>
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-xs">
                <span className="flex items-center gap-1">
                  <Monitor className="size-3.5" />
                  ローカル
                </span>
                {props.context}
                <div className="ms-auto">
                  <Button
                    size="xs"
                    variant="ghost-muted"
                    disabled={props.probing}
                    onClick={props.onProbe}
                  >
                    <RefreshCw />
                    {props.probing ? "確認中…" : "モデルを確認"}
                  </Button>
                </div>
              </div>
            </ComposerSurface.ContextStrip>
          </ComposerSurface.Shell>
          {props.guide}
        </div>
      </div>
    </div>
  );
}
