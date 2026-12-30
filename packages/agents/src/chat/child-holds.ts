interface ChildHold {
    parentId: string;
    toolUseId: string;
    childId: string;
    clients: Set<string>;
}

/* A client that asked to follow a conversation which still loads. Whatever lets the client go meanwhile cancels it. */
export interface ChildOpening {
    readonly clientId: string;
    readonly parentId: string;
    readonly toolUseId: string;
}

function keyOf({ parentId, toolUseId }: Pick<ChildOpening, 'parentId' | 'toolUseId'>): string {
    return `${parentId}\n${toolUseId}`;
}

/*
 * The clients that follow the conversation of the agent behind a task row, per row. Every change of that
 * agent goes through `move`, which tells whoever follows the row to read again.
 */
export class ChildHolds {
    private readonly holds = new Map<string, ChildHold>();
    private readonly openings = new Set<ChildOpening>();
    private readonly tell: (clientId: string, parentId: string, toolUseId: string) => void;

    constructor(tell: (clientId: string, parentId: string, toolUseId: string) => void) {
        this.tell = tell;
    }

    open(opening: ChildOpening): ChildOpening {
        this.openings.add(opening);

        return opening;
    }

    /* Ends an opening without a hold, for a read that failed; nothing once it was acquired or canceled. */
    cancel(opening: ChildOpening): void {
        this.openings.delete(opening);
    }

    /* Turns an opening into a hold on `childId`, unless it was canceled while it loaded. */
    acquire(opening: ChildOpening, childId: string): void {
        if (!this.openings.delete(opening)) {
            return;
        }

        const { clientId, parentId, toolUseId } = opening;
        const key = keyOf(opening);
        const hold = this.holds.get(key);

        if (hold) {
            this.move(hold, childId);
            hold.clients.add(clientId);
        } else {
            this.holds.set(key, { parentId, toolUseId, childId, clients: new Set([clientId]) });
        }
    }

    /* Moves every hold on this row to the agent `childOf` names for its chat; a fork holds a copy of the row. */
    follow(toolUseId: string, childOf: (parentId: string) => string | null): void {
        for (const hold of this.holds.values()) {
            if (hold.toolUseId === toolUseId) {
                this.move(hold, childOf(hold.parentId) ?? hold.childId);
            }
        }
    }

    /* The conversation of `childId` grew. */
    changed(childId: string): void {
        for (const hold of this.holds.values()) {
            if (hold.childId === childId) {
                this.tellAll(hold);
            }
        }
    }

    release(clientId: string, parentId: string, toolUseId: string): void {
        this.drop((entry) => entry.parentId === parentId && entry.toolUseId === toolUseId, clientId);
    }

    releaseClient(clientId: string): void {
        this.drop(() => true, clientId);
    }

    releaseParent(parentId: string): void {
        this.drop((entry) => entry.parentId === parentId);
    }

    /* Lets go of the rows that match, for one client or, without one, for all of them. */
    private drop(matches: (entry: Pick<ChildOpening, 'parentId' | 'toolUseId'>) => boolean, clientId?: string): void {
        for (const opening of this.openings) {
            if (matches(opening) && (clientId === undefined || opening.clientId === clientId)) {
                this.openings.delete(opening);
            }
        }

        for (const [key, hold] of this.holds) {
            if (!matches(hold)) {
                continue;
            }

            if (clientId !== undefined) {
                hold.clients.delete(clientId);
            }

            if (clientId === undefined || hold.clients.size === 0) {
                this.holds.delete(key);
            }
        }
    }

    private move(hold: ChildHold, childId: string): void {
        if (hold.childId !== childId) {
            hold.childId = childId;
            this.tellAll(hold);
        }
    }

    private tellAll(hold: ChildHold): void {
        for (const clientId of hold.clients) {
            this.tell(clientId, hold.parentId, hold.toolUseId);
        }
    }
}
