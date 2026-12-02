const express = require('express');
const router = express.Router();
// --- FIX: Import dbModule correctly ---
const dbModule = require('../db'); 
const { checkAuth } = require('../middlewares/jwtAuthMiddleware');
router.use(checkAuth); // All product-supplier endpoints require an authenticated user

// --- Helper function to run a single DB query as a promise ---
// These helpers are local to this module and use the passed dbInstance.
const dbRun = (dbInstance, sql, params = []) => { // Added dbInstance parameter
    if (!dbInstance) throw new Error("Database instance not available for dbRun.");
    return new Promise((resolve, reject) => {
        // --- Use dbModule.dbRun ---
        dbModule.dbRun(dbInstance, sql, params, function(err) { // Use dbModule helper
            if (err) {
                console.error('DB_RUN_ERROR:', err.message, 'SQL:', sql, 'PARAMS:', params);
                reject(err);
            } else {
                resolve(this); // Contains lastID, changes
            }
        });
    });
};

// Helper function to get all data
const dbAll = (dbInstance, sql, params = []) => { // Added dbInstance parameter
    if (!dbInstance) throw new Error("Database instance not available for dbAll.");
    return new Promise((resolve, reject) => {
        // --- Use dbModule.dbAll ---
        dbModule.dbAll(dbInstance, sql, params, (err, rows) => { // Use dbModule helper
            if (err) {
                console.error('DB_ALL_ERROR:', err.message, 'SQL:', sql, 'PARAMS:', params);
                reject(err);
            } else {
                resolve(rows || []); // Ensure an empty array is returned if no rows
            }
        });
    });
};

// Helper function to get a single row
const dbGet = (dbInstance, sql, params = []) => { // Added dbInstance parameter
    if (!dbInstance) throw new Error("Database instance not available for dbGet.");
    return new Promise((resolve, reject) => {
        // --- Use dbModule.dbGet ---
        dbModule.dbGet(dbInstance, sql, params, (err, row) => { // Use dbModule helper
            if (err) {
                console.error('DB_GET_ERROR:', err.message, 'SQL:', sql, 'PARAMS:', params);
                reject(err);
            } else {
                resolve(row);
            }
        });
    });
};

// --- Helper to generate low stock notifications ---
async function generateNotificationForLowStock(dbInstance, productId, companyId) { // Added dbInstance parameter
    try {
        // Pass dbInstance to dbGet
        const product = await dbModule.dbGet(dbInstance, `SELECT product_name, current_stock, low_stock_threshold FROM products WHERE id = ? AND company_id = ?`, [productId, companyId]); 
        if (!product) return; // Product not found

        // Check if low stock threshold is set and if current stock is below it
        if (product.low_stock_threshold > 0 && product.current_stock <= product.low_stock_threshold) {
            const message = `Low stock alert for ${product.product_name}. Current stock: ${product.current_stock}.`;
            // Check if a similar unread notification already exists
            // Pass dbInstance to dbGet and dbRun
            const existingNotification = await dbModule.dbGet(dbInstance, `SELECT id FROM notifications WHERE message = ? AND is_read = 0`, [message]); 
            if (!existingNotification) {
                await dbModule.dbRun(dbInstance, `INSERT INTO notifications (message, type, link) VALUES (?, ?, ?)`, 
                    [message, 'warning', `/inventory#product-${productId}`]);
            }
        }
    } catch (error) {
        console.error(`[Low Stock Notification] Error processing product ${productId}:`, error.message);
    }
}


// --- Helper to create financial transactions for initial stock ---
async function createInitialStockTransaction(dbInstance, productId, supplierId, purchasePrice) { // Added dbInstance parameter
    console.log(`[AUTO-TX] Checking if initial stock transaction is needed for Product ID: ${productId}, Supplier ID: ${supplierId}`);
    
    // --- Ensure dbInstance is valid ---
    if (!dbInstance) throw new Error("Database instance is required for createInitialStockTransaction.");
    // --- END ---

    // Step 1: Get the product's current stock.
    const product = await dbGet(dbInstance, 'SELECT current_stock FROM products WHERE id = ?', [productId]); 
    
    // Step 2: If there's no stock or no purchase price, we don't need a transaction.
    if (!product || product.current_stock <= 0) {
        console.log(`[AUTO-TX] Product ${productId} has no stock or invalid price. Skipping initial stock transaction.`);
        return;
    }

    const stockValue = product.current_stock * purchasePrice;
    if (stockValue <= 0) {
        console.log(`[AUTO-TX] Initial stock for product ${productId} has no value (stock * price = 0). Skipping transaction.`);
        return;
    }

    // Step 3: IMPORTANT - Check if an initial stock transaction has ALREADY been created for this product.
    // This prevents double-counting if the seeding/linking process runs multiple times.
    const checkSql = `SELECT id FROM transactions WHERE category = 'Initial Stock Purchase (On Credit)' AND description LIKE ?`;
    const checkDesc = `Initial stock value for product ID ${productId}%`;
    const existingTx = await dbGet(dbInstance, checkSql, [checkDesc]);
    
    if (existingTx) {
        console.log(`[AUTO-TX] Initial stock transaction for product ${productId} already exists (ID: ${existingTx.id}). Skipping creation.`);
        return; // Transaction already exists, so we resolve successfully.
    }

    // Step 4: No duplicates found, so create the financial transaction.
    // This represents the initial purchase of stock from a supplier on credit.
    // It increases the amount the business owes the supplier (Lender), hence positive amount for transaction.
    const insertSql = `INSERT INTO transactions (lender_id, amount, description, category, date, company_id) VALUES (?, ?, ?, ?, ?, ?)`;
    const description = `Initial stock value for product ID ${productId} from supplier ID ${supplierId}`;
    const category = 'Initial Stock Purchase (On Credit)';
    const date = new Date().toISOString().split('T')[0]; // Use today's date
    
    await dbRun(dbInstance, insertSql, [supplierId, stockValue, description, category, date, product.company_id]);
    console.log(`[AUTO-TX] SUCCESS: Automatically created initial stock purchase transaction for product ${productId}. Amount: ${stockValue}`);
}


// GET all product suppliers for a specific product
router.get('/product/:productId', async (req, res) => { // Made handler async
    const { productId } = req.params;
    const companyId = req.user.active_company_id; 
    if (!companyId) return res.status(400).json({ error: "No active company selected." });
    if (!productId) return res.status(400).json({ error: "Product ID is required." });

    // --- FIX: Obtain DB instance ---
    let dbInstance;
    try {
        dbInstance = await dbModule.db;
    } catch (dbError) {
        console.error("FATAL: DB connection error in GET /product-suppliers/product/:productId:", dbError.message);
        return res.status(500).json({ error: "Database connection error." });
    }
    // --- END FIX ---

    const sql = `
        SELECT 
            ps.id as product_supplier_id, 
            ps.product_id, 
            ps.supplier_id, 
            ps.supplier_sku, 
            ps.purchase_price, 
            ps.lead_time_days,
            ps.is_preferred,
            ps.notes,
            l.lender_name as supplier_name
        FROM product_suppliers ps
        JOIN lenders l ON ps.supplier_id = l.id
        WHERE ps.product_id = ? AND l.company_id = ? -- Ensure link is to a supplier within the same company
        ORDER BY ps.is_preferred DESC, l.lender_name ASC
    `;
    
    try {
        // Pass dbInstance to dbAll
        const rows = await dbModule.dbAll(dbInstance, sql, [productId, companyId]); 
        res.json(rows || []);
    } catch (err) {
        console.error("Error fetching suppliers for product:", err.message);
        res.status(500).json({ error: "Failed to fetch suppliers for product.", details: err.message });
    }
});

// GET all products for a specific supplier
router.get('/supplier/:supplierId', async (req, res) => { // Made handler async
    const { supplierId } = req.params;
    const companyId = req.user.active_company_id; 
    if (!companyId) return res.status(400).json({ error: "No active company selected." });
    if (!supplierId) return res.status(400).json({ error: "Supplier ID is required." });

    // --- FIX: Obtain DB instance ---
    let dbInstance;
    try {
        dbInstance = await dbModule.db;
    } catch (dbError) {
        console.error("FATAL: DB connection error in GET /product-suppliers/supplier/:supplierId:", dbError.message);
        return res.status(500).json({ error: "Database connection error." });
    }
    // --- END FIX ---

    const sql = `
        SELECT 
            ps.id as product_supplier_id, 
            ps.product_id, 
            ps.supplier_id, 
            ps.supplier_sku, 
            ps.purchase_price, 
            ps.lead_time_days,
            ps.is_preferred,
            ps.notes,
            p.product_name,
            p.sku as product_sku,
            p.current_stock
        FROM product_suppliers ps
        JOIN products p ON ps.product_id = p.id
        WHERE ps.supplier_id = ? AND p.company_id = ? -- Filter by supplier and company
        ORDER BY p.product_name ASC
    `;
    
    try {
        // Pass dbInstance to dbAll
        const rows = await dbModule.dbAll(dbInstance, sql, [supplierId, companyId]); 
        res.json(rows || []);
    } catch (err) {
        console.error("Error fetching products for supplier:", err.message);
        res.status(500).json({ error: "Failed to fetch products for supplier.", details: err.message });
    }
});

// POST /product-suppliers - Link a supplier to a product
router.post('/', async (req, res) => { // Made handler async
    const { 
        product_id, supplier_id, supplier_sku, 
        purchase_price, lead_time_days, is_preferred, notes 
    } = req.body;

    // --- VALIDATION ---
    if (!product_id || !supplier_id) {
        return res.status(400).json({ error: "Product ID and Supplier ID are required." });
    }
    const finalPurchasePrice = purchase_price ? parseFloat(purchase_price) : 0;
    if (isNaN(finalPurchasePrice)) {
        return res.status(400).json({ error: "Purchase price must be a valid number if provided." });
    }
    // --- END VALIDATION ---

    const sql = `INSERT INTO product_suppliers 
                 (product_id, supplier_id, supplier_sku, purchase_price, lead_time_days, is_preferred, notes, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))`;
    
    let dbInstance; // Declare dbInstance
    try {
        dbInstance = await dbModule.db; // Obtain DB instance
        // Pass dbInstance to dbRun
        const result = await dbModule.dbRun(dbInstance, sql, [
            product_id, 
            supplier_id, 
            supplier_sku || null, 
            finalPurchasePrice, 
            lead_time_days ? parseInt(lead_time_days) : null,
            is_preferred ? 1 : 0, // Store boolean as integer 0 or 1
            notes || null
        ]);
        
        // --- AUTOMATION LOGIC TRIGGER ---
        // If the link is marked as preferred and has a valid purchase price, attempt to create the initial stock transaction.
        if (is_preferred && finalPurchasePrice > 0) {
            await createInitialStockTransaction(dbInstance, product_id, supplier_id, finalPurchasePrice); // Pass dbInstance
        }
        
        res.status(201).json({ id: result.lastID, message: "Product linked to supplier successfully." });
        
    } catch (err) {
        // --- FIX: Handle UNIQUE constraint violation ---
        if (err.code === 'SQLITE_CONSTRAINT' && err.message.includes('UNIQUE constraint failed') && err.message.includes('product_suppliers')) {
            return res.status(400).json({ error: "This product is already linked to this supplier." });
        }
        console.error("Error linking product to supplier:", err.message);
        res.status(500).json({ error: "Failed to link product to supplier.", details: err.message });
    }
});

// PUT /product-suppliers/:productSupplierId - Update a product-supplier link
router.put('/:productSupplierId', async (req, res) => { // Made handler async
    const { productSupplierId } = req.params;
    const companyId = req.user.active_company_id; // Needed for context, though not in schema directly, assumes ownership
    if (!companyId) return res.status(400).json({ error: "No active company selected." });
    if (!productSupplierId) return res.status(400).json({ error: "Product-Supplier Link ID is required." });

    const { 
        supplier_sku, purchase_price, lead_time_days, is_preferred, notes 
    } = req.body;

    const finalPurchasePrice = purchase_price ? parseFloat(purchase_price) : 0;
    if (isNaN(finalPurchasePrice)) {
        return res.status(400).json({ error: "Purchase price must be a valid number if provided." });
    }
    
    const sql = `UPDATE product_suppliers 
                 SET supplier_sku = ?, purchase_price = ?, lead_time_days = ?, is_preferred = ?, notes = ?, updated_at = datetime('now')
                 WHERE id = ?`; // No companyId check here, assumes link ID is sufficient or handled via user auth context
    
    let dbInstance; // Declare dbInstance
    try {
        dbInstance = await dbModule.db; // Obtain DB instance
        // Pass dbInstance to dbRun
        const result = await dbModule.dbRun(dbInstance, sql, [
            supplier_sku || null, 
            finalPurchasePrice, 
            lead_time_days ? parseInt(lead_time_days) : null,
            is_preferred ? 1 : 0, // Store boolean as integer 0 or 1
            notes || null,
            productSupplierId
        ]);
        
        if (result.changes === 0) {
            return res.status(404).json({ error: "Product-supplier link not found." });
        }
        
        // --- Trigger automation logic if needed (e.g., if preferred status changed or price updated) ---
        // Re-fetch product and supplier details to pass to the automation logic if necessary.
        // For simplicity, we'll assume the automation logic (if required on update) is handled elsewhere or triggered by specific logic.
        // If price or preferred status changes impact other systems, those handlers would be called here.
        
        res.json({ message: "Product-supplier link updated successfully." });
    } catch (err) {
        console.error("Error updating product-supplier link:", err.message);
        res.status(500).json({ error: "Failed to update product-supplier link.", details: err.message });
    }
});

// DELETE /product-suppliers/:productSupplierId - Unlink a supplier from a product
router.delete('/:productSupplierId', async (req, res) => { // Made handler async
    const { productSupplierId } = req.params;
    // No direct companyId check here as the link is identified by its own ID.
    // We assume the user is authorized to perform this action based on the token's company context.

    // --- FIX: Obtain DB instance ---
    let dbInstance;
    try {
        dbInstance = await dbModule.db;
    } catch (dbError) {
        console.error("FATAL: DB connection error in DELETE /product-suppliers/:productSupplierId:", dbError.message);
        return res.status(500).json({ error: "Database connection error." });
    }
    // --- END FIX ---

    const sql = 'DELETE FROM product_suppliers WHERE id = ?';
    try {
        // Pass dbInstance to dbRun
        const result = await dbModule.dbRun(dbInstance, sql, [productSupplierId]); 
        
        if (result.changes === 0) {
            return res.status(404).json({ error: "Product-supplier link not found." });
        }
        res.json({ message: "Product unlinked from supplier successfully." });
    } catch (err) {
        console.error("Error unlinking product from supplier:", err.message);
        res.status(500).json({ error: "Failed to unlink product from supplier.", details: err.message });
    }
});

module.exports = router;