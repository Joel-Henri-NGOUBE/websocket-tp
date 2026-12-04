export type Participant = {
    pseudo: string;
    room: string | null;
};

export type Poll = {
    id: number;
    room: string;
    question: string;
    choices: string[];
    open: boolean;
};

export type Vote = {
    pollId: Poll["id"];
    pseudo: Participant["pseudo"];
    choice: string;
};
