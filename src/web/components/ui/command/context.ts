import { createContext } from "reka-ui";
import type { Ref } from "vue";

export interface CommandFilterState {
  search: string;
  filtered: {
    count: number;
    items: Map<string, number>;
    groups: Set<string>;
  };
}

export interface CommandContext {
  allItems: Ref<Map<string, string>>;
  allGroups: Ref<Map<string, Set<string>>>;
  filterState: CommandFilterState;
}

export const [useCommand, provideCommandContext] = createContext<CommandContext>("CommandPalette");

export interface CommandGroupContext {
  id: string;
}

export const [useCommandGroup, provideCommandGroupContext] = createContext<CommandGroupContext>("CommandGroup");
