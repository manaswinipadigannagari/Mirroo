export type Role = "owner" | "editor" | "commenter" | "viewer";

export interface EvaluationSessionResponse {
  board_id: string;
  owner_token: string;
  editor_token: string;
  commenter_token: string;
  viewer_token: string;
}
