"use client";

import React, { useState, useRef, useEffect, useCallback } from "react";
import {
  Bot,
  Send,
  Terminal,
  ChevronDown,
  ChevronRight,
  Loader2,
  Zap,
  ShieldAlert,
  BatteryCharging,
  Flame,
  Route,
  Server,
} from "lucide-react";
import { dispatchAgent } from "@/lib/api";
import type { Coordinate, AgentChatResponse, ToolExecutionLog } from "@/types";

/* ── Props ─────────────────────────────────────────────────────── */
interface AgentChatProps {
  origin: Coordinate;
  destination: Coordinate;
}

interface ChatMessage {
  role: "user" | "agent" | "system";
  text: string;
  logs?: ToolExecutionLog[];
  timestamp: string;
}

/* ── Scenario Quick Triggers ──────────────────────────────────── */
const quickScenarios = [
  {
    label: "2 PM Extreme Heatwave",
    icon: <Flame className="h-3 w-3" />,
    prompt:
      "Simulate 2 PM Extreme Heatwave conditions in Phoenix Metro: ground temperature at 49°C, ambient at 43°C. Reroute all active vans to thermally-cooled corridors and assess battery degradation risk.",
    color: "text-red-400 hover:border-red-500/40",
  },
  {
    label: "5-Stop Delivery Manifest",
    icon: <Route className="h-3 w-3" />,
    prompt:
      "Optimize a 5-stop delivery manifest for EV Van 402 through downtown Phoenix. Prioritize streets with tree canopy shade and minimize battery cooling energy consumption. Show the energy savings versus the fastest GPS route.",
    color: "text-cyan-400 hover:border-cyan-500/40",
  },
  {
    label: "Throttle Depot Chargers",
    icon: <BatteryCharging className="h-3 w-3" />,
    prompt:
      "Throttle DC fast chargers at Phoenix Central Depot to 50kW. Ground temperature is 46°C. Evaluate thermal safety of charging at this ambient and recommend maximum safe charge rate.",
    color: "text-amber-400 hover:border-amber-500/40",
  },
];

/* ── Timestamp helper ─────────────────────────────────────────── */
function nowTimestamp(): string {
  const d = new Date();
  return `${d.getHours().toString().padStart(2, "0")}:${d.getMinutes().toString().padStart(2, "0")}:${d.getSeconds().toString().padStart(2, "0")}`;
}

/* ── Main Component ───────────────────────────────────────────── */
export default function AgentChat({ origin, destination }: AgentChatProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      role: "system",
      text: "ThermoFleet Dispatch v4.0 · Groq Llama 3.3-70B · Deterministic heuristic fallback active.\nConnected to FortyGuard 20m thermal mesh.\nReady for scenario simulation.",
      timestamp: nowTimestamp(),
    },
  ]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [streamText, setStreamText] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, streamText]);

  /* ── Typewriter streaming simulation ────────────────────────── */
  const typewriterStream = useCallback((fullText: string, logs?: ToolExecutionLog[]) => {
    let idx = 0;
    setStreamText("");
    const interval = setInterval(() => {
      idx += 3;
      if (idx >= fullText.length) {
        clearInterval(interval);
        setStreamText("");
        setMessages((prev) => [
          ...prev,
          { role: "agent", text: fullText, logs, timestamp: nowTimestamp() },
        ]);
        setLoading(false);
      } else {
        setStreamText(fullText.slice(0, idx));
      }
    }, 12);
    return () => clearInterval(interval);
  }, []);

  /* ── Send Message ───────────────────────────────────────────── */
  const sendMessage = async (text: string) => {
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
      typewriterStream(res.response_text, res.tool_logs);
    } catch (e) {
      const errorText = `⚠ AGENT ERROR: ${e instanceof Error ? e.message : "Unknown error"}`;
      setMessages((prev) => [...prev, { role: "agent", text: errorText, timestamp: nowTimestamp() }]);
      setLoading(false);
    }
  };

  return (
    <div className="glass-terminal flex h-[520px] flex-col overflow-hidden terminal-scanline">
      {/* ── Header ─────────────────────────────────────────────── */}
      <div className="flex items-center gap-2 border-b border-cyan-500/10 px-4 py-2.5">
        <div className="relative">
          <Terminal className="h-4 w-4 text-cyan-400" />
          <span
            className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-emerald-400"
            style={{ boxShadow: "0 0 6px rgba(16,185,129,0.8)" }}
          />
        </div>
        <span className="text-[10px] font-bold uppercase tracking-[0.2em] text-cyan-400 glow-cyan-text">
          Autonomous Command
        </span>
        <span className="ml-auto flex items-center gap-1 text-[8px] text-slate-600">
          <Server className="h-2.5 w-2.5" />
          Groq · Llama 3.3-70B
        </span>
      </div>

      {/* ── Scenario Quick Triggers ────────────────────────────── */}
      <div className="flex gap-1.5 border-b border-cyan-500/8 px-3 py-2">
        {quickScenarios.map((s, i) => (
          <button
            key={i}
            onClick={() => sendMessage(s.prompt)}
            disabled={loading}
            className={`glass-sm flex cursor-pointer items-center gap-1 px-2 py-1 text-[9px] font-medium transition-all ${s.color} disabled:opacity-40`}
          >
            {s.icon}
            <span>{s.label}</span>
          </button>
        ))}
      </div>

      {/* ── Message Log ────────────────────────────────────────── */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-3 py-2 space-y-2.5">
        {messages.map((msg, i) => (
          <div key={i} className={`animate-fade-in ${msg.role === "user" ? "flex justify-end" : ""}`}>
            {msg.role === "system" ? (
              <div className="border-l-2 border-cyan-500/30 pl-2.5 py-1">
                <div className="flex items-center gap-1 mb-0.5">
                  <Bot className="h-3 w-3 text-cyan-500/60" />
                  <span className="mono text-[8px] text-cyan-500/40">{msg.timestamp}</span>
                </div>
                <pre className="mono whitespace-pre-wrap text-[10px] text-cyan-400/70 leading-relaxed">
                  {msg.text}
                </pre>
              </div>
            ) : msg.role === "user" ? (
              <div className="max-w-[85%] rounded-lg border border-cyan-500/20 bg-cyan-500/5 px-3 py-2">
                <div className="flex items-center justify-end gap-1 mb-0.5">
                  <span className="mono text-[8px] text-slate-600">{msg.timestamp}</span>
                  <Zap className="h-2.5 w-2.5 text-cyan-400/50" />
                </div>
                <span className="text-[11px] text-slate-200">{msg.text}</span>
              </div>
            ) : (
              <div className="space-y-1.5">
                <div className="border-l-2 border-emerald-500/30 pl-2.5 py-1">
                  <div className="flex items-center gap-1 mb-0.5">
                    <Bot className="h-3 w-3 text-emerald-400" />
                    <span className="mono text-[8px] text-slate-600">{msg.timestamp}</span>
                  </div>
                  <pre className="mono whitespace-pre-wrap text-[10px] text-slate-300 leading-relaxed">
                    {msg.text}
                  </pre>
                </div>
                {msg.logs && msg.logs.length > 0 && <ToolLogAccordion logs={msg.logs} />}
              </div>
            )}
          </div>
        ))}

        {/* Streaming output */}
        {loading && streamText && (
          <div className="border-l-2 border-emerald-500/30 pl-2.5 py-1 animate-fade-in">
            <div className="flex items-center gap-1 mb-0.5">
              <Bot className="h-3 w-3 text-emerald-400" />
              <span className="mono text-[8px] text-slate-600">streaming…</span>
            </div>
            <pre className="mono whitespace-pre-wrap text-[10px] text-slate-300 leading-relaxed terminal-cursor">
              {streamText}
            </pre>
          </div>
        )}

        {loading && !streamText && (
          <div className="animate-fade-in flex items-center gap-2 px-1 py-2">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-400" />
            <span className="mono text-[10px] text-slate-500">
              Executing dispatch reasoning chain…
            </span>
          </div>
        )}
      </div>

      {/* ── Input Bar ──────────────────────────────────────────── */}
      <div className="flex items-center gap-2 border-t border-cyan-500/10 px-3 py-2.5">
        <span className="mono text-[10px] text-cyan-500/40">▸</span>
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && sendMessage(input)}
          placeholder="Enter dispatch command…"
          disabled={loading}
          className="flex-1 bg-transparent mono text-[11px] text-slate-200 placeholder:text-slate-600 outline-none disabled:opacity-50"
        />
        <button
          onClick={() => sendMessage(input)}
          disabled={loading || !input.trim()}
          className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md bg-cyan-500/15 text-cyan-400 transition-all hover:bg-cyan-500/25 hover:shadow-[0_0_10px_rgba(0,240,255,0.2)] disabled:opacity-30"
        >
          <Send className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}

/* ── Tool Log Accordion ───────────────────────────────────────── */
function ToolLogAccordion({ logs }: { logs: ToolExecutionLog[] }) {
  const [open, setOpen] = useState(false);

  return (
    <div className="glass-sm overflow-hidden text-[9px] ml-2.5">
      <button
        onClick={() => setOpen(!open)}
        className="flex w-full cursor-pointer items-center gap-1.5 px-3 py-1.5 text-left text-slate-500 transition-colors hover:text-slate-400"
      >
        <Terminal className="h-2.5 w-2.5" />
        <span className="mono font-medium">{logs.length} tool call{logs.length > 1 ? "s" : ""}</span>
        {open ? <ChevronDown className="ml-auto h-3 w-3" /> : <ChevronRight className="ml-auto h-3 w-3" />}
      </button>
      {open && (
        <div className="border-t border-slate-800/50 px-3 py-2 space-y-2">
          {logs.map((log, i) => (
            <div key={i} className="space-y-0.5">
              <span className="mono font-semibold text-cyan-500">
                ⨁ {log.tool_name}
              </span>
              <pre className="mono overflow-x-auto whitespace-pre-wrap text-slate-500 text-[9px] leading-relaxed">
                {log.tool_output.slice(0, 400)}
                {log.tool_output.length > 400 && "…"}
              </pre>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
