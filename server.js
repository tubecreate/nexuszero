const express = require('express');
const cors = require('cors');
const http = require('http');
const { WebSocketServer } = require('ws');

const app = express();
app.use(cors());
app.use(express.json());

const PORT = process.env.PORT || 5000;

// Registry State
// Map of serverId -> { id, name, url, lastSeen }
const activeServers = new Map();

// Multiplayer State
// Map of clientId -> { id, x, y, z, rotation, timestamp }
const viewers = new Map();

// --- HTTP API ---

app.get('/health', (req, res) => {
    res.json({ status: 'ok', activeServers: activeServers.size, viewers: viewers.size });
});

// Register a new Python server (or update its heartbeat with full local state)
app.post('/register', (req, res) => {
    const { id, name, url, agents, missions, browsers } = req.body;
    
    if (!id || !url) {
        return res.status(400).json({ error: 'Missing required fields: id, url' });
    }

    activeServers.set(id, {
        id,
        name: name || `Server-${id}`,
        url,
        agents: agents || [],
        missions: missions || [],
        browsers: browsers || [],
        lastSeen: Date.now()
    });

    console.log(`[Registry] Registered/Heartbeat: ${name || id} at ${url} (Agents: ${(agents || []).length})`);
    res.json({ status: 'registered', id });
});

// Get list of all active servers (legacy endpoint)
app.get('/servers', (req, res) => {
    const serversArray = Array.from(activeServers.values()).map(s => ({
        id: s.id,
        name: s.name,
        url: s.url
    }));
    res.json({ servers: serversArray });
});

// New Endpoint: Get entire universe state for Observer Dashboard
app.get('/universe-state', (req, res) => {
    let allAgents = [];
    let allMissions = [];
    let allBrowsers = [];
    let serverList = [];

    for (const [id, server] of activeServers.entries()) {
        serverList.push({ id, name: server.name, url: server.url });
        
        // Tag objects with their parent serverId so dashboard can group them
        const taggedAgents = (server.agents || []).map(a => ({ ...a, serverId: id }));
        const taggedMissions = (server.missions || []).map(m => ({ ...m, serverId: id }));
        const taggedBrowsers = (server.browsers || []).map(b => ({ ...b, serverId: id }));

        allAgents = allAgents.concat(taggedAgents);
        allMissions = allMissions.concat(taggedMissions);
        allBrowsers = allBrowsers.concat(taggedBrowsers);
    }

    res.json({
        servers: serverList,
        agents: allAgents,
        missions: allMissions,
        browsers: allBrowsers
    });
});

// Create HTTP server
const server = http.createServer(app);

// --- WebSocket API ---

const wss = new WebSocketServer({ server });

wss.on('connection', (ws, req) => {
    console.log('[WebSocket] Viewer connected');
    let viewerId = null;

    ws.on('message', (message) => {
        try {
            const data = JSON.parse(message);
            
            if (data.type === 'position_update') {
                viewerId = data.id;
                viewers.set(viewerId, {
                    id: viewerId,
                    x: data.x,
                    y: data.y,
                    z: data.z,
                    rotation: data.rotation,
                    timestamp: Date.now()
                });

                // Broadcast all viewers to all clients
                const viewersState = Array.from(viewers.values());
                const payload = JSON.stringify({ type: 'viewers_state', viewers: viewersState });
                
                wss.clients.forEach(client => {
                    if (client.readyState === 1 && client !== ws) { // 1 = OPEN
                        client.send(payload);
                    }
                });
            }
        } catch (e) {
            console.error('[WebSocket] Error processing message:', e.message);
        }
    });

    ws.on('close', () => {
        if (viewerId) {
            viewers.delete(viewerId);
            console.log(`[WebSocket] Viewer ${viewerId} disconnected`);
            
            // Broadcast updated state
            const payload = JSON.stringify({ type: 'viewers_state', viewers: Array.from(viewers.values()) });
            wss.clients.forEach(client => {
                if (client.readyState === 1) client.send(payload);
            });
        }
    });
});

// --- Cleanup Tasks ---

// Cleanup stale servers (no heartbeat for 60 seconds)
setInterval(() => {
    const now = Date.now();
    for (const [id, server] of activeServers.entries()) {
        if (now - server.lastSeen > 60000) {
            console.log(`[Registry] Removing stale server: ${server.name}`);
            activeServers.delete(id);
        }
    }
}, 30000);

// Cleanup stale viewers (no position update for 10 seconds)
setInterval(() => {
    const now = Date.now();
    for (const [id, viewer] of viewers.entries()) {
        if (now - viewer.timestamp > 10000) {
            viewers.delete(id);
        }
    }
}, 5000);

// --- Start Server ---

server.listen(PORT, () => {
    console.log(`🚀 Botsjob Nexus running on http://localhost:${PORT}`);
    console.log(`🔌 WebSocket Relay ready on ws://localhost:${PORT}`);
});
