// server.js

const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');

// --- IMPORTANT: Import db module for access to dbPromise and helpers ---
let dbModule;
try {
    dbModule = require('./db'); // Ensure db.js is correctly placed and exports modules
    console.log("[Server.js] Successfully required dbModule.");
} catch (err) {
    console.error(`[Server.js] FATAL ERROR: Could not load dbModule! ${err.message}`);
    process.exit(1); // Exit if dbModule is critical and fails to load
}

const app = express();

// --- Middleware Setup ---
app.use(cors()); // Enable Cross-Origin Resource Sharing
app.use(express.json()); // Parse JSON request bodies

// --- Middleware Imports ---
let authMiddleware, auditLogMiddlewareModule;
try {
    // Import JWT authentication middleware
    const authResult = require('./middlewares/jwtAuthMiddleware'); // Assuming this is the correct path
    authMiddleware = authResult.authMiddleware;
    console.log("[Server.js] Successfully required jwtAuthMiddleware.");
} catch (err) {
    console.error(`[Server.js] FATAL ERROR: Could not load jwtAuthMiddleware! ${err.message}`);
    process.exit(1); // Exit if auth middleware is critical and fails to load
}
try {
    // Import audit log middleware
    auditLogMiddlewareModule = require('./middlewares/auditLogMiddleware'); // Assuming this path is correct
    console.log("[Server.js] Successfully required auditLogMiddleware.");
} catch (err) {
    // Log a warning if audit logging is optional or if there's a minor issue.
    console.warn(`[Server.js] WARN: Could not load auditLogMiddleware! ${err.message}. Audit logging may be disabled.`);
}

// --- Route List Definition ---
// This array defines all the route modules to be loaded and mounted.
const routeList = [
    { name: 'partyRoutes', path: './routes/partyRoutes' }, // Maps to /api/users
    { name: 'companyRoutes', path: './routes/companyRoutes' }, // Maps to /api/company
    { name: 'ledgerRoutes', path: './routes/ledgerRoutes' }, // Maps to /api/ledger
    { name: 'inventoryRoutes', path: './routes/inventoryRoutes' }, // Maps to /api/products
    { name: 'productRoutes', path: './routes/productRoutes'}, // Also maps to /api/products
    { name: 'invoiceRoutes', path: './routes/invoiceRoutes' }, // Maps to /api/invoice
    { name: 'reportRoutes', path: './routes/reportRoutes' }, // Maps to /api/report
    { name: 'chitFundRoutes', path: './routes/chitFundRoutes' }, // Maps to /api/chit-fund
    { name: 'importRoutes', path: './routes/importRoutes' }, // Maps to /api/import
    { name: 'reconciliationRoutes', path: './routes/reconciliationRoutes' }, // Maps to /api/reconciliation
    { name: 'transactionRoutes', path: './routes/transactionRoutes'}, // Maps to /api/transaction
    // auditLogRoutes exports middleware, not a router to be mounted directly here.
    { name: 'notificationRoutes', path: './routes/notificationRoutes'}, // Maps to /api/notifications
    { name: 'voucherRoutes', path: './routes/voucherRoutes'}, // Maps to /api/voucher
    { name: 'jwtAuthRoutes', path: './routes/jwtAuthRoutes'}, // Maps to /api/jwt-auth
    { name: 'lenderRoutes', path: './routes/lenderRoutes'}, // Maps to /api/lenders
    // --- ADDING MAPPINGS FOR THE NEWLY IDENTIFIED ROUTES (businessAgreementRoutes, salesOrderRoutes) ---
    // These are crucial to resolve the 404 errors.
    { name: 'businessAgreementRoutes', path: './routes/businessAgreementRoutes' }, // Should map to /api/business-agreements
    { name: 'salesOrderRoutes', path: './routes/salesOrderRoutes' }, // Should map to /api/sales-orders
    { name: 'productSupplierRoutes', path: './routes/productSupplierRoutes' }, // Maps to /api/product-suppliers
    // --- END ADDITION ---
];

// --- Load and Initialize Routers ---
const loadedRouters = {}; // Store successfully loaded router instances
console.log("--- ROUTE LOADING DIAGNOSTICS (server.js) ---");
for (const { name, path: routePath } of routeList) {
    try {
        const resolvedPath = path.join(__dirname, routePath); // Construct the absolute path to the route file
        console.log(`  -> Attempting to load ${name} from ${routePath}...`);

        // Check if the route file actually exists before trying to require it.
        if (!fs.existsSync(resolvedPath + '.js')) {
            throw new Error(`Module file not found at: ${resolvedPath}.js`);
        }

        // Dynamically import the route module.
        const moduleExport = require(resolvedPath);

        // Check if the module exports a valid Express Router instance.
        // A router instance has methods like 'use', 'get', 'post', etc., and a 'stack' property.
        if (moduleExport && typeof moduleExport.use === 'function' && moduleExport.stack !== undefined) {
            loadedRouters[name] = moduleExport; // Store the router if it's valid
            console.log(`✅ ${name} loaded successfully.`);
        }
        // Special handling for auditLogRoutes, which exports middleware, not a router to be mounted directly.
        else if (name === 'auditLogRoutes' && typeof moduleExport.auditLogMiddleware === 'function') {
            console.log(`✅ ${name} loaded successfully (exports middleware).`);
            // The auditLogMiddleware is applied separately below.
        }
        else {
            // If the module exports something else, log an error.
            console.error(`❌ ${name} did not export a valid express.Router instance or the expected auditLogMiddleware function.`);
        }
    } catch (error) {
        // Log any errors encountered during the loading process for a specific route.
        console.error(`❌ Failed to load ${name} at ${routePath}: ${error.message}`);
        // --- CRITICAL MODULE CHECK ---
        // If essential modules like 'db' or 'jwtAuthMiddleware' fail to load, the server cannot function.
        // Exit the process immediately in such cases.
        if (name === 'dbModule' || name === 'jwtAuthMiddleware') { // Corrected check for dbModule loading error
            console.error(`[Server.js] FATAL ERROR: Critical module '${name}' failed to load! Exiting.`);
            process.exit(1); // Terminate the process
        }
        // For non-critical routes, we log the error but allow the server to continue loading others.
    }
}
console.log("--- ROUTE LOADING COMPLETE --- \n");

// --- Apply Authentication Middleware Globally for API Routes ---
console.log("Applying authMiddleware globally for /api routes...");
// This middleware will run for every request that starts with '/api'.
// It attaches user information to `req.user` if a valid token is provided.
app.use('/api', authMiddleware);
console.log("authMiddleware applied for /api routes.");

// --- Mount All Successfully Loaded Routers ---
console.log("--- MOUNTING ROUTES ---");
for (const { name, path: routePath } of routeList) {
    const router = loadedRouters[name];
    // Only mount the router if it was successfully loaded.
    if (router) {
        let baseRoute;

        // --- Consistent Base Route Generation ---
        // Map route names to their corresponding API base paths.
        // This ensures consistent URL structure, e.g., /api/users, /api/products.
        if (name === 'partyRoutes') baseRoute = 'users';
        else if (name === 'companyRoutes') baseRoute = 'company';
        else if (name === 'ledgerRoutes') baseRoute = 'ledger';
        else if (name === 'inventoryRoutes') baseRoute = 'products'; // Map inventoryRoutes to /products
        else if (name === 'productRoutes') baseRoute = 'products'; // Map productRoutes also to /products
        else if (name === 'invoiceRoutes') baseRoute = 'invoice';
        else if (name === 'reportRoutes') baseRoute = 'report';
        else if (name === 'chitFundRoutes') baseRoute = 'chit-fund';
        else if (name === 'importRoutes') baseRoute = 'import';
        else if (name === 'reconciliationRoutes') baseRoute = 'reconciliation';
        else if (name === 'transactionRoutes') baseRoute = 'transaction';
        // auditLogRoutes is handled via middleware, so we skip mounting its router here.
        else if (name === 'notificationRoutes') baseRoute = 'notifications';
        else if (name === 'voucherRoutes') baseRoute = 'voucher';
        else if (name === 'jwtAuthRoutes') baseRoute = 'jwt-auth';
        else if (name === 'lenderRoutes') baseRoute = 'lenders'; // Map lenderRoutes to /lenders

        // --- ADDING MAPPINGS FOR THE NEWLY IDENTIFIED ROUTES ---
        // These are critical for resolving the 404 errors previously encountered.
        else if (name === 'businessAgreementRoutes') baseRoute = 'business-agreements';
        else if (name === 'salesOrderRoutes') baseRoute = 'sales-orders';
        else if (name === 'productSupplierRoutes') baseRoute = 'product-suppliers';
        // --- END ADDITION ---
        else {
            // Generic conversion for any other routes: remove 'Routes' suffix and convert camelCase to kebab-case.
            baseRoute = name.replace(/Routes$/, ''); // e.g., MyRoute -> My
            baseRoute = baseRoute.replace(/([A-Z])/g, '-$1').toLowerCase(); // e.g., MyRoute -> my-route
        }

        const mountedPath = `/api/${baseRoute}`; // Construct the final API path
        app.use(mountedPath, router); // Mount the router at its designated API path
        console.log(`Mounted route: ${mountedPath}`);
    }
    // If `router` is null/undefined, it means the file failed to load (error already logged). We skip mounting it.
}
console.log("--- ROUTE MOUNTING COMPLETE ---\n");

// --- Apply Audit Log Middleware ---
console.log("Applying auditLogMiddleware...");
// Check if the audit log middleware module was loaded successfully and exports the required function.
if (auditLogMiddlewareModule && typeof auditLogMiddlewareModule.auditLogMiddleware === 'function') {
    // Apply middleware to all requests starting with '/api'.
    // This ensures that audit logging is active for all API endpoints.
    app.use('/api', auditLogMiddlewareModule.auditLogMiddleware);
    console.log("auditLogMiddleware applied to /api routes.");
} else {
    // If middleware is missing or not exported correctly, log a warning.
    console.warn("Audit Log Middleware was not loaded or exported correctly. Audit logging is disabled.");
}

// --- Serve Static Files ---
// This middleware serves static assets (HTML, CSS, JS, images) from the 'public' directory.
const publicDir = path.join(__dirname, 'public');
console.log(`Serving static files from: ${publicDir}`);
app.use(express.static(publicDir));

// --- Catch-all Route for Single Page Application (SPA) Fallback ---
// This route MUST be the last one defined. It handles any GET requests that are not
// matched by static files or API routes. It assumes these are client-side routes.
app.get('*', (req, res, next) => {
    const requestedPath = req.originalUrl;

    // Specific redirects for entry points like the root or login/signup pages.
    if (requestedPath === '/' || requestedPath === '/login.html') {
        res.sendFile(path.join(publicDir, 'login.html'));
    } else if (requestedPath === '/signup.html') {
        res.sendFile(path.join(publicDir, 'signup.html'));
    }
    // If the path starts with '/api' and wasn't handled by mounted routers, it's a 404.
    else if (requestedPath.startsWith('/api')) {
        console.warn(`API route not found for requested path: ${requestedPath}`);
        res.status(404).json({ error: 'API endpoint not found.' });
    }
    // For all other unhandled GET requests, serve the main SPA entry point (dashboard.html).
    // This allows the client-side routing to take over.
    else {
        let filePath = path.join(publicDir, requestedPath);

        // Check if the requested path corresponds to an actual file.
        // If not, serve the SPA entry point (dashboard.html).
        if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
            console.log(`SPA fallback: File not found at '${filePath}'. Serving dashboard.html instead.`);
            res.sendFile(path.join(publicDir, 'dashboard.html'));
        } else {
            // If the file exists, serve it directly (e.g., CSS, JS, images requested by the SPA).
            res.sendFile(filePath);
        }
    }
});

// --- Global Error Handler ---
// This middleware MUST be the last one registered to catch all errors.
app.use((err, req, res, next) => {
    // Log the full error stack for server-side debugging.
    console.error("❌ UNHANDLED SERVER ERROR:", err.stack || err.message || err);

    // If response headers have already been sent, we cannot send a new response.
    // Pass the error to Express's default error handler in this case.
    if (res.headersSent) {
        return next(err);
    }

    // Determine the appropriate status code. Use the code set by the route handler if it's an error (>= 400),
    // otherwise default to 500 Internal Server Error.
    const statusCode = res.statusCode >= 400 ? res.statusCode : 500;

    // Send a standardized JSON error response to the client.
    res.status(statusCode).json({
        error: 'An internal server error occurred.',
        // Provide the error message if available, otherwise a generic fallback.
        details: err.message || 'No further details available.',
    });
});

// --- Start Server ---
const PORT = process.env.PORT || 3000; // Use environment variable or default to 3000
app.listen(PORT, () => {
    console.log(`✅ Server running successfully on port ${PORT}`);
});