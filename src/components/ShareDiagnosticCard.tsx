"use client";

import type { ReactNode } from "react";
import { IconCheck, IconCopy, IconShare } from "@tabler/icons-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

interface ShareDiagnosticCardProps {
  title: string;
  description: string;
  shareUrl: string;
  copied: boolean;
  copyLabel: string;
  copiedLabel: string;
  onCopy: () => void;
  children?: ReactNode;
}

export default function ShareDiagnosticCard({
  title,
  description,
  shareUrl,
  copied,
  copyLabel,
  copiedLabel,
  onCopy,
  children,
}: ShareDiagnosticCardProps) {
  return (
    <Card className="min-w-0 overflow-hidden">
      <CardHeader className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="secondary" className="gap-1">
            <IconShare className="size-3" />
            Share
          </Badge>
        </div>
        <CardTitle className="text-base">{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="min-w-0 space-y-3">
        {children}
        <p className="min-w-0 truncate rounded-md border bg-muted/30 px-2.5 py-2 font-mono text-[11px] text-muted-foreground" title={shareUrl}>
          {shareUrl}
        </p>
        <Button type="button" variant="secondary" size="sm" onClick={onCopy}>
          {copied ? <IconCheck className="size-3.5" /> : <IconCopy className="size-3.5" />}
          {copied ? copiedLabel : copyLabel}
        </Button>
      </CardContent>
    </Card>
  );
}
