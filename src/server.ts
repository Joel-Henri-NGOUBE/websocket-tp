import express from "express";
import { createServer } from "node:http";
import { Server } from "socket.io";
import type { Participant, Poll, Vote } from "./types.js";

interface EvenementsClient {
    "rejoindre-salle": (nomSalle: unknown) => void;
    "ouvrir-sondage": (donnees: unknown) => void;
    "cloturer-sondage": (nomSalle: unknown) => void;
}

interface EvenementsServeur {
    "salle-rejointe": (nomSalle: string) => void;
    "erreur-salle": (message: string) => void;
    "liste-presences": (pseudos: string[]) => void;
    "sondage-ouvert": (sondage: Poll) => void;
    "erreur-sondage": (message: string) => void;
    "sondage-cloture": (resultats: ResultatsFinaux) => void;
    "resultats-finaux": (resultats: ResultatsFinaux) => void;
}

interface DonneesSocket {
    participant: Participant;
}

interface DemandeSondage {
    room: unknown;
    question: unknown;
    choices: unknown;
}

interface ResultatsFinaux {
    pollId: Poll["id"];
    room: Poll["room"];
    question: Poll["question"];
    choices: { choice: string; votes: number }[];
}

const salles = ["salle-1", "salle-2", "salle-3"] as const;
const sondages: Poll[] = [];
const votes: Vote[] = [];
let prochainIdSondage = 1;

function estListeDeChoix(valeur: unknown): valeur is string[] {
    if (!Array.isArray(valeur)) return false;

    return valeur.length >= 2 && valeur.length <= 4 && valeur.every(
        (choix: unknown) => typeof choix === "string" && choix.trim() !== "",
    );
}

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

animateurs.on("connection", (socket) => {
    socket.on("ouvrir-sondage", (donnees) => {
        if (typeof donnees !== "object" || donnees === null) {
            socket.emit("erreur-sondage", "Les données du sondage sont invalides.");
            return;
        }

        const demande = donnees as DemandeSondage;
        const salle = salles.find((salleDisponible) => salleDisponible === demande.room);

        if (salle === undefined) {
            socket.emit("erreur-sondage", "La salle sélectionnée est invalide.");
            return;
        }

        if (typeof demande.question !== "string" || demande.question.trim() === "") {
            socket.emit("erreur-sondage", "La question ne peut pas être vide.");
            return;
        }

        if (!estListeDeChoix(demande.choices)) {
            socket.emit("erreur-sondage", "Le sondage doit contenir de 2 à 4 choix non vides.");
            return;
        }

        const sondageDejaOuvert = sondages.some(
            (sondage) => sondage.room === salle && sondage.open,
        );

        if (sondageDejaOuvert) {
            socket.emit("erreur-sondage", "Un sondage est déjà ouvert dans cette salle.");
            return;
        }

        const sondage: Poll = {
            id: prochainIdSondage,
            room: salle,
            question: demande.question.trim(),
            choices: demande.choices.map((choix) => choix.trim()),
            open: true,
        };
        prochainIdSondage += 1;
        sondages.push(sondage);
        socket.emit("sondage-ouvert", sondage);
    });

    socket.on("cloturer-sondage", (nomSalle) => {
        const salle = salles.find((salleDisponible) => salleDisponible === nomSalle);

        if (salle === undefined) {
            socket.emit("erreur-sondage", "La salle sélectionnée est invalide.");
            return;
        }

        const sondage = sondages.find(
            (sondageOuvert) => sondageOuvert.room === salle && sondageOuvert.open,
        );

        if (!sondage) {
            socket.emit("erreur-sondage", "Aucun sondage ouvert dans cette salle.");
            return;
        }

        sondage.open = false;
        const resultats: ResultatsFinaux = {
            pollId: sondage.id,
            room: sondage.room,
            question: sondage.question,
            choices: sondage.choices.map((choice) => ({
                choice,
                votes: votes.filter(
                    (vote) => vote.pollId === sondage.id && vote.choice === choice,
                ).length,
            })),
        };

        io.to(salle).emit("resultats-finaux", resultats);
        socket.emit("sondage-cloture", resultats);
    });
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