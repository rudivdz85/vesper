export interface TodoTask { id: string; content: string; project: string; priority: 1 | 2 | 3 | 4; due: { date: string; time: string | null } | null; deadline: string | null; duration: number | null; blocked: boolean; snoozedUntil: string | null }
export interface TodoClient {
  fetchTasks(since: Date): Promise<{ open: TodoTask[]; completed: { id: string; content: string; completedAt: string }[] }>;
  addTask(content: string, description: string): Promise<{ id: string }>;
  completeTask(id: string): Promise<"ok" | "recurring">;
}
