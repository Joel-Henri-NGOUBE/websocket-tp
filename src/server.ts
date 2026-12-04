import express from "express";
import { createServer } from "node:http";
import { Server } from "socket.io";
import type { Participant } from "./types.js";

interface DonneesSocket {
    participant: Participant;
}

const app = express();
app.use(express.json());
app.use(express.static("public"));

const server = createServer(app);
const io = new Server<never, never, never, DonneesSocket>(server, {
    transports: ["websocket"],
});
const pseudosConnectes: string[] = [];

io.use((socket, next) => {
    const pseudoRecu: unknown = socket.handshake.auth.pseudo;

    if (typeof pseudoRecu !== "string" || pseudoRecu.trim() === "") {
        next(new Error("Le pseudo est obligatoire."));
        return;
    }

    const pseudo = pseudoRecu.trim();
    const pseudoDejaPris = pseudosConnectes.some(
        (pseudoConnecte) => pseudoConnecte.toLowerCase() === pseudo.toLowerCase(),
    );

    if (pseudoDejaPris) {
        next(new Error("Ce pseudo est déjà utilisé."));
        return;
    }

    socket.data.participant = { pseudo, room: null };
    pseudosConnectes.push(pseudo);
    next();
});

io.on("connection", (socket) => {
    socket.on("disconnect", () => {
        const index = pseudosConnectes.indexOf(socket.data.participant.pseudo);
        if (index !== -1) pseudosConnectes.splice(index, 1);
    });
});

const port = Number(process.env.PORT) || 3000;
server.listen(port, () => console.log(`Serveur démarré sur le port ${port}`));