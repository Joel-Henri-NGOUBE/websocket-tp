import express from "express";
import { createServer } from "node:http";
import { Server } from "socket.io";
import type { Participant } from "./types.js";

interface EvenementsClient {
    "rejoindre-salle": (nomSalle: unknown) => void;
}

interface EvenementsServeur {
    "salle-rejointe": (nomSalle: string) => void;
    "erreur-salle": (message: string) => void;
    "liste-presences": (pseudos: string[]) => void;
}

interface DonneesSocket {
    participant: Participant;
}

const salles = ["salle-1", "salle-2", "salle-3"] as const;

const app = express();
app.use(express.json());
app.use(express.static("public"));
app.get("/admin", (_request, response) => {
    response.sendFile("index.html", { root: "public" });
});

const server = createServer(app);
const io = new Server<EvenementsClient, EvenementsServeur, never, DonneesSocket>(server, {
    transports: ["websocket"],
});
const animateurs = io.of("/admin");
const pseudosConnectes: string[] = [];
const participants: Participant[] = [];

animateurs.use((socket, next) => {
    const tokenRecu: unknown = socket.handshake.auth.token;
    const tokenAttendu = process.env.ADMIN_TOKEN;

    if (!tokenAttendu || tokenAttendu.trim() === "") {
        next(new Error("L'accès animateur n'est pas configuré sur le serveur."));
        return;
    }

    if (typeof tokenRecu !== "string" || tokenRecu !== tokenAttendu) {
        next(new Error("Token animateur incorrect."));
        return;
    }

    next();
});

function envoyerListePresences(nomSalle: string) {
    const pseudos = participants
        .filter((participant) => participant.room === nomSalle)
        .map((participant) => participant.pseudo);

    io.to(nomSalle).emit("liste-presences", pseudos);
}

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
    participants.push(socket.data.participant);

    socket.on("rejoindre-salle", (nomSalle) => {
        const salle = salles.find((salleDisponible) => salleDisponible === nomSalle);

        if (salle === undefined) {
            socket.emit("erreur-salle", "Cette salle n'existe pas.");
            return;
        }

        const ancienneSalle = socket.data.participant.room;
        if (ancienneSalle !== null && ancienneSalle !== salle) {
            socket.leave(ancienneSalle);
            socket.data.participant.room = null;
            envoyerListePresences(ancienneSalle);
        }

        socket.join(salle);
        socket.data.participant.room = salle;
        socket.emit("salle-rejointe", salle);
        envoyerListePresences(salle);
    });

    socket.on("disconnect", () => {
        const salle = socket.data.participant.room;
        if (salle !== null) {
            socket.data.participant.room = null;
            envoyerListePresences(salle);
        }

        const indexParticipant = participants.indexOf(socket.data.participant);
        if (indexParticipant !== -1) participants.splice(indexParticipant, 1);

        const index = pseudosConnectes.indexOf(socket.data.participant.pseudo);
        if (index !== -1) pseudosConnectes.splice(index, 1);
    });
});

const port = Number(process.env.PORT) || 3000;
server.listen(port, () => console.log(`Serveur démarré sur le port ${port}`));