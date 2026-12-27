export type AiJobOperation = "cluster" | "diagram" | "summary" | "facilitator" | "critique";
export type AiJobStatus = "pending" | "processing" | "completed" | "failed" | "cancelled";

export interface AiClusterGroup {
  label: string;
  noteIds: string[];
  color: string;
}

export interface AiClusterResult {
  groups: AiClusterGroup[];
}

export interface AiDiagramResult {
  nodes: Array<{ key: string; label: string; shape: "rect" | "ellipse" }>;
  edges: Array<{ from: string; to: string; label: string }>;
}

export interface AiSummaryResult {
  summary: string;
  decisions: string[];
  actionItems: string[];
  questions: string[];
}

export interface AiFacilitatorResult {
  suggestions: string[];
}

export interface AiCritiqueResult {
  suggestions: Array<{
    category: "scalability" | "reliability" | "security" | "bottleneck";
    title: string;
    detail: string;
    recommendation: string;
    objectIds: string[];
  }>;
}

export interface AiJobDto {
  id: string;
  boardId: string;
  operation: AiJobOperation;
  status: AiJobStatus;
  progress: number;
  attempts: number;
  cancellationRequested: boolean;
  basis?: Array<{
    id: string;
    text: string;
    x: number;
    y: number;
    w: number;
    h: number;
    color?: string;
    groupId?: string;
    groupLabel?: string;
  }>;
  result?: AiClusterResult | AiDiagramResult | AiSummaryResult | AiFacilitatorResult | AiCritiqueResult;
  error?: string;
  createdAt: string;
  updatedAt: string;
}
