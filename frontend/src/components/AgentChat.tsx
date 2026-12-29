"use client";

import React, { useState, useRef, useEffect, useCallback } from "react";
import ReactMarkdown from "react-markdown";
import {
  BatteryCharging,
  Bot,
  ChevronDown,
  ChevronRight,
  Flame,
  Loader2,
  Route,
  Send,
  Terminal,
} from "lucide-react";
import { dispatchAgent } from "@/lib/api";
import type {
  AgentChatResponse,
  Coordinate,
  ToolExecutionLog,
  WorkspaceAction,
} from "@/types";

interface AgentChatProps {
  origin: Coordinate;
  destination: Coordinate;
  onExecuteActions?: (actions: WorkspaceAction[]) => void;
}

interface ChatMessage {
  role: "user" | "agent" | "system";
  text: string;
  logs?: ToolExecutionLog[];
  actions?: WorkspaceAction[];
  timestamp: string;
}

function actionLabel(a: WorkspaceAction): string {
  switch (a.type) {
    case "set_heatwave":
      return a.enabled ? "Heatwave 44°C enabled" : "Live Weather enabled";
    case "set_city":
      return `Switched to ${a.city}`;
    case "reoptimize":
      return "Fleet re-optimized";
    case "select_vehicle":
      return `Focused ${a.vehicle_id?.toUpperCase()}`;
    case "sim_control":
      return `Simulation: ${a.action}${a.speed ? ` (${a.speed}x)` : ""}`;
    case "set_thermal_mode":
      return `Layer: ${a.mode}`;
    default:
      return a.type;
  }
}

const QUICK_SCENARIOS = [
  {
    label: "Heatwave Reroute",
    icon: <Flame className="h-3 w-3" />,
    prompt:
      "Simulate 2 PM heatwave conditions (44°C ground temperature). Reroute EV fleet to cooler corridors and evaluate battery degradation risk.",
  },
  {
    label: "Route Check",
    icon: <Route className="h-3 w-3" />,
    prompt:
      "Compare fastest vs thermal-optimal route for EV Van 402 and report HVAC cooling savings.",
  },
  {
    label: "Depot Charging",
    icon: <BatteryCharging className="h-3 w-3" />,
    prompt:
      "Evaluate DC fast charging safety at Phoenix Central Depot with 44°C ground temperature and recommend charge rate.",
  },
];

function nowTimestamp(): string {
  const d = new Date();
  return `${d.getHours().toString().padStart(2, "0")}:${d.getMinutes().toString().padStart(2, "0")}`;
}

export default function AgentChat({
  origin,
  destination,
  onExecuteActions,
}: AgentChatProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      role: "system",
      text: "Dispatch agent ready. Ask about route thermal risk, charging safety, or driver heat strain.",
      timestamp: nowTimestamp(),
    },
  ]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, loading]);

  const sendMessage = useCallback(
    async (text: string) => {
      if (!text.trim() || loading) return;
      setMessages((prev) => [...prev, { role: "user", text, timestamp: nowTimestamp() }]);
      setInput("");
      setLoading(true);

      try {
        const res: AgentChatResponse = await dispatchAgent({
          message: text,
          origin,
          destination,
        });
        const actions = res.workspace_actions ?? [];
        if (actions.length > 0 && onExecuteActions) {
          onExecuteActions(actions);
        }
        setMessages((prev) => [
          ...prev,
          {
            role: "agent",
            text: res.response_text,
            logs: res.tool_logs,
            actions,
            timestamp: nowTimestamp(),
          },
        ]);
      } catch (e) {
        const errorText = `Request failed: ${e instanceof Error ? e.message : "Unknown error"}`;
        setMessages((prev) => [
          ...prev,
          { role: "agent", text: errorText, timestamp: nowTimestamp() },
        ]);
      } finally {
        setLoading(false);
      }
    },
    [loading, origin, destination, onExecuteActions],
  );

  return (
    <div className="flex h-[480px] flex-col overflow-hidden rounded-lg border border-white/[0.08] bg-[#111114] text-[#F4F4F5] shadow-2xl">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-white/[0.08] bg-[#0B0D11] px-3.5 py-2.5">
        <div className="flex items-center gap-2">
          <Terminal className="h-3.5 w-3.5 text-emerald-400" />
          <span className="text-[12px] font-semibold text-[#F4F4F5]">
            Dispatch Agent
          </span>
        </div>
        <span className="font-mono text-[10px] text-[#A1A1AA]">llama-3.3-70b</span>
      </div>

      {/* Quick Prompts */}
      <div className="flex gap-1.5 border-b border-white/[0.08] px-3 py-2">
        {QUICK_SCENARIOS.map((s) => (
          <button
            key={s.label}
            type="button"
            onClick={() => sendMessage(s.prompt)}
            disabled={loading}
            className="flex cursor-pointer items-center gap-1 rounded border border-white/[0.08] bg-[#09090B] px-2 py-1 text-[10px] font-medium text-[#A1A1AA] transition-colors hover:border-white/[0.2] hover:text-[#F4F4F5] disabled:opacity-40"
          >
            {s.icon}
            <span>{s.label}</span>
          </button>
        ))}
      </div>

      {/* Messages */}
      <div ref={scrollRef} className="flex-1 space-y-3 overflow-y-auto px-3.5 py-3">
        {messages.map((msg, i) => (
          <div key={i} className={msg.role === "user" ? "flex justify-end" : ""}>
            {msg.role === "system" ? (
              <div className="rounded border border-white/[0.06] bg-[#09090B] px-3 py-2 text-[11px] text-[#A1A1AA]">
                {msg.text}
              </div>
            ) : msg.role === "user" ? (
              <div className="max-w-[85%] rounded-md border border-emerald-500/25 bg-emerald-500/10 px-3 py-2 text-[12px] text-[#F4F4F5]">
                {msg.text}
              </div>
            ) : (
              <div className="space-y-1.5">
                <div className="flex items-center gap-1.5 text-[10px] text-[#A1A1AA]">
                  <Bot className="h-3 w-3 text-emerald-400" />
                  <span className="font-mono">{msg.timestamp}</span>
                </div>
                <div className="rounded-md border border-white/[0.08] bg-[#09090B] px-3 py-2.5 text-[12px] leading-relaxed text-[#F4F4F5]">
                  <ReactMarkdown
                    components={{
                      h1: ({ children }) => (
                        <h3 className="mb-1.5 mt-2 text-[13px] font-semibold text-[#F4F4F5]">
                          {children}
                        </h3>
                      ),
                      h2: ({ children }) => (
                        <h3 className="mb-1 mt-2 text-[12px] font-semibold text-[#F4F4F5]">
                          {children}
                        </h3>
                      ),
                      h3: ({ children }) => (
                        <h4 className="mb-1 mt-2 text-[12px] font-semibold text-emerald-400">
                          {children}
                        </h4>
                      ),
                      h4: ({ children }) => (
                        <h4 className="mb-1 mt-2 text-[11px] font-semibold text-[#F4F4F5]">
                          {children}
                        </h4>
                      ),
                      p: ({ children }) => <p className="mb-1.5 last:mb-0">{children}</p>,
                      ul: ({ children }) => (
                        <ul className="mb-1.5 list-disc space-y-0.5 pl-4 text-[#A1A1AA]">
                          {children}
                        </ul>
                      ),
                      li: ({ children }) => <li className="text-[#F4F4F5]/90">{children}</li>,
                      strong: ({ children }) => (
                        <strong className="font-semibold text-[#F4F4F5]">{children}</strong>
                      ),
                      code: ({ children }) => (
                        <code className="rounded bg-white/[0.07] px-1 py-0.5 font-mono text-[11px] text-emerald-400">
                          {children}
                        </code>
                      ),
                    }}
                  >
                    {msg.text}
                  </ReactMarkdown>
                </div>
                {msg.actions && msg.actions.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {msg.actions.map((act, idx) => (
                      <span
                        key={idx}
                        className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-300"
                      >
                        ✓ {actionLabel(act)}
                      </span>
                    ))}
                  </div>
                )}
                {msg.logs && msg.logs.length > 0 && <ToolLogAccordion logs={msg.logs} />}
              </div>
            )}
          </div>
        ))}

        {loading && (
          <div className="flex items-center gap-2 text-[11px] text-[#A1A1AA]">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />
            <span>Evaluating thermal tools…</span>
          </div>
        )}
      </div>

      {/* Input */}
      <div className="flex items-center gap-2 border-t border-white/[0.08] bg-[#0B0D11] px-3 py-2.5">
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && sendMessage(input)}
          placeholder="Ask dispatch agent…"
          disabled={loading}
          className="flex-1 bg-transparent text-[12px] text-[#F4F4F5] placeholder:text-[#A1A1AA]/70 outline-none disabled:opacity-50"
        />
        <button
          type="button"
          onClick={() => sendMessage(input)}
          disabled={loading || !input.trim()}
          className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md bg-[#10B981] text-[#09090B] transition-opacity hover:opacity-90 disabled:opacity-30"
        >
          <Send className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}

function ToolLogAccordion({ logs }: { logs: ToolExecutionLog[] }) {
  const [open, setOpen] = useState(false);

  return (
    <div className="overflow-hidden rounded border border-white/[0.08] bg-[#09090B] text-[10px]">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full cursor-pointer items-center gap-1.5 px-2.5 py-1.5 text-left text-[#A1A1AA] hover:text-[#F4F4F5]"
      >
        <Terminal className="h-3 w-3" />
        <span className="font-mono">
          {logs.length} tool call{logs.length > 1 ? "s" : ""}
        </span>
        {open ? (
          <ChevronDown className="ml-auto h-3 w-3" />
        ) : (
          <ChevronRight className="ml-auto h-3 w-3" />
        )}
      </button>
      {open && (
        <div className="space-y-2 border-t border-white/[0.08] px-2.5 py-2">
          {logs.map((log, i) => (
            <div key={i}>
              <div className="font-mono font-semibold text-emerald-400">
                {log.tool_name}
              </div>
              <pre className="mt-0.5 overflow-x-auto whitespace-pre-wrap font-mono text-[10px] leading-relaxed text-[#A1A1AA]">
                {log.tool_output.slice(0, 360)}
                {log.tool_output.length > 360 && "…"}
              </pre>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
