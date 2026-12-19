"use client";

import { useRef, useState } from "react";
import { IconCheck, IconCopy } from "@tabler/icons-react";
import { Button } from "@/components/ui/button";

export default function ChannelLinkCopy({ url, isZh, short = false }: { url: string; isZh: boolean; short?: boolean }) {
  const text = useRef<HTMLParagraphElement>(null);
  const direct = useRef<HTMLTextAreaElement>(null);
  const [result, setResult] = useState<{ url: string; ok: boolean }>();
  const copied = result?.url === url && result.ok;
  const failed = result?.url === url && !result.ok;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setResult({ url, ok: true });
    } catch {
      direct.current?.focus();
      direct.current?.select();
      if (text.current) window.getSelection()?.selectAllChildren(text.current);
      setResult({ url, ok: false });
    }
  };
  return (
    <div className={short ? "lp-frost-well min-w-0 space-y-3 rounded-xl p-3.5" : "space-y-3"}>
      {!short ? (
        <textarea ref={direct} readOnly value={url} rows={3} spellCheck={false}
          aria-label={isZh ? "UTM 直链" : "Tagged URL"} onFocus={event => event.currentTarget.select()}
          className="lp-frost-well block w-full resize-y rounded-xl p-3.5 text-sm leading-relaxed [overflow-wrap:anywhere]" />
      ) : (
        <p ref={text} className="select-all text-sm leading-relaxed [overflow-wrap:anywhere]">
          {url.split(/(?=[?&])/).map((part, index) => (
            <span key={index} className="inline-block max-w-full align-top">{part}</span>
          ))}
        </p>
      )}
      <div className={short ? "flex flex-wrap items-center justify-between gap-2" : "flex flex-col-reverse items-center"}>
        <span role="status" className={short ? "text-xs text-muted-foreground" : failed ? "mt-2 text-[13px] text-muted-foreground" : "sr-only"}>
          {failed ? (isZh ? "请手动复制上方链接" : "Select and copy the URL manually")
            : short ? (isZh ? "已保存到当前项目" : "Saved to this project") : copied ? (isZh ? "直链已复制" : "URL copied") : null}
        </span>
        <Button type="button" className={short ? undefined : "w-full"} size={short ? "sm" : "lg"} onClick={copy}>
          {copied ? <IconCheck /> : <IconCopy />}
          {copied ? (isZh ? "已复制" : "Copied") : short ? (isZh ? "复制短链" : "Copy shortlink") : (isZh ? "复制直链" : "Copy direct URL")}
        </Button>
      </div>
    </div>
  );
}
