import express from "express";
import { createServer } from "node:http";
import { Server } from "socket.io";
import type { Participant, Poll, Vote } from "./types.js";

interface EvenementsClient {
    "rejoindre-salle": (nomSalle: unknown) => void;
    "ouvrir-sondage": (donnees: unknown) => void;
    "cloturer-sondage": (nomSalle: unknown) => void;
    voter: (donnees: unknown) => void;
}

interface EvenementsServeur {
    "salle-rejointe": (nomSalle: string) => void;
    "erreur-salle": (message: string) => void;
    "liste-presences": (pseudos: string[]) => void;
    "sondage-ouvert": (sondage: Poll) => void;
    "erreur-sondage": (message: string) => void;
    "sondage-cloture": (resultats: ResultatsFinaux) => void;
    "resultats-finaux": (resultats: ResultatsFinaux) => void;
    "sondage-actuel": (sondage: EtatSondage | null) => void;
    "vote-accepte": (pollId: Poll["id"]) => void;
    "erreur-vote": (message: string) => void;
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

interface EtatSondage extends ResultatsFinaux {
    open: boolean;
}

interface DemandeVote {
    pollId: unknown;
    choice: unknown;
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

function calculerResultats(sondage: Poll): ResultatsFinaux {
    return {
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
}

function creerEtatSondage(sondage: Poll): EtatSondage {
    return { ...calculerResultats(sondage), open: sondage.open };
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
        socket.join(salle);
        socket.emit("sondage-ouvert", sondage);
        const etat = creerEtatSondage(sondage);
        io.to(salle).emit("sondage-actuel", etat);
        animateurs.to(salle).emit("sondage-actuel", etat);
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
        const resultats = calculerResultats(sondage);

        io.to(salle).emit("resultats-finaux", resultats);
        io.to(salle).emit("sondage-actuel", null);
        animateurs.to(salle).emit("resultats-finaux", resultats);
        animateurs.to(salle).emit("sondage-actuel", null);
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

        const sondageOuvert = sondages.find(
            (sondage) => sondage.room === salle && sondage.open,
        );
        socket.emit(
            "sondage-actuel",
            sondageOuvert ? creerEtatSondage(sondageOuvert) : null,
        );
    });

    socket.on("voter", (donnees) => {
        if (typeof donnees !== "object" || donnees === null) {
            socket.emit("erreur-vote", "Les données du vote sont invalides.");
            return;
        }

        const demande = donnees as DemandeVote;
        const sondage = sondages.find((sondageEnregistre) => sondageEnregistre.id === demande.pollId);

        if (!sondage) {
            socket.emit("erreur-vote", "Ce sondage n'existe pas.");
            return;
        }

        if (!sondage.open) {
            socket.emit("erreur-vote", "Le sondage est clos.");
            return;
        }

        if (socket.data.participant.room !== sondage.room) {
            socket.emit("erreur-vote", "Vous n'êtes pas dans la salle du sondage.");
            return;
        }

        if (typeof demande.choice !== "string" || !sondage.choices.includes(demande.choice)) {
            socket.emit("erreur-vote", "Ce choix n'existe pas dans le sondage.");
            return;
        }

        const pseudoDejaVote = votes.some(
            (vote) =>
                vote.pollId === sondage.id &&
                vote.pseudo.toLowerCase() === socket.data.participant.pseudo.toLowerCase(),
        );

        if (pseudoDejaVote) {
            socket.emit("erreur-vote", "Vous avez déjà voté pour ce sondage.");
            return;
        }

        votes.push({
            pollId: sondage.id,
            pseudo: socket.data.participant.pseudo,
            choice: demande.choice,
        });
        socket.emit("vote-accepte", sondage.id);
        const etat = creerEtatSondage(sondage);
        io.to(sondage.room).emit("sondage-actuel", etat);
        animateurs.to(sondage.room).emit("sondage-actuel", etat);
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