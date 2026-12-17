require('dotenv').config();
const express = require('express');
const multer = require('multer');
const mongoose = require('mongoose');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

// 1. MongoDB Atlas සම්බන්ධ කිරීම
mongoose.connect(process.env.MONGO_URI)
  .then(() => console.log('Connected to MongoDB Atlas successfully!'))
  .catch((err) => console.error('MongoDB connection error:', err));

// 2. Database Schema & Model (Files සහ Folders සඳහා)
const itemSchema = new mongoose.Schema({
  name: { type: String, required: true },
  parentFolder: { type: String, default: '' },
  relPath: { type: String, required: true, unique: true },
  isDirectory: { type: Boolean, default: false },
  size: { type: Number, default: 0 },
  mimeType: { type: String, default: '' },
  fileData: { type: Buffer },
  createdAt: { type: Date, default: Date.now }
});

const Item = mongoose.model('Item', itemSchema);

function sanitizeName(name) {
  return String(name || '')
    .trim()
    .replace(/[^a-zA-Z0-9._-]/g, '_');
}

function cleanFolderPath(folderPath = '') {
  return String(folderPath || '').replace(/^[/\\]+|[/\\]+$/g, '');
}

const activeTokens = new Set();

function requireAuth(req, res, next) {
  const token = req.headers['x-auth-token'];
  if (!token || !activeTokens.has(token)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  next();
}

// Login Endpoint
app.post('/api/login', (req, res) => {
  const { username, password } = req.body;
  if (
    username === process.env.ADMIN_USER &&
    password === process.env.ADMIN_PASS
  ) {
    const token = Math.random().toString(36).slice(2) + Date.now().toString(36);
    activeTokens.add(token);
    return res.json({ token });
  }
  return res.status(401).json({ error: 'Invalid credentials' });
});

// Create Folder
app.post('/api/folders', requireAuth, async (req, res) => {
  try {
    const currentFolder = cleanFolderPath(req.body.currentFolder);
    const safeFolderName = sanitizeName(req.body.folderName);

    if (!safeFolderName) {
      return res.status(400).json({ error: 'Invalid folder name' });
    }

    const relPath = currentFolder ? `${currentFolder}/${safeFolderName}` : safeFolderName;

    const existing = await Item.findOne({ relPath });
    if (existing) {
      return res.status(409).json({ error: 'Folder already exists' });
    }

    await Item.create({
      name: safeFolderName,
      parentFolder: currentFolder,
      relPath,
      isDirectory: true
    });

    res.json({ message: 'Folder created', folderName: safeFolderName });
  } catch (err) {
    res.status(500).json({ error: 'Failed to create folder' });
  }
});

// Multer Memory Storage (15MB දක්වා files සඳහා)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 }
});

// Upload File
app.post('/api/upload', requireAuth, (req, res) => {
  upload.single('file')(req, res, async (err) => {
    if (err) {
      return res.status(400).json({ error: err.message || 'Upload failed' });
    }
    if (!req.file) {
      return res.status(400).json({ error: 'No file uploaded' });
    }

    try {
      const currentFolder = cleanFolderPath(req.query.folder);
      const safeName = Date.now() + '-' + sanitizeName(req.file.originalname);
      const relPath = currentFolder ? `${currentFolder}/${safeName}` : safeName;

      await Item.create({
        name: safeName,
        parentFolder: currentFolder,
        relPath,
        isDirectory: false,
        size: req.file.size,
        mimeType: req.file.mimetype,
        fileData: req.file.buffer
      });

      res.json({ message: 'Uploaded', filename: safeName });
    } catch (dbErr) {
      res.status(500).json({ error: 'Database save failed' });
    }
  });
});

// List Folders & Files
app.get('/api/items', requireAuth, async (req, res) => {
  try {
    const folder = cleanFolderPath(req.query.folder);
    const docs = await Item.find({ parentFolder: folder }).select('-fileData');

    const items = docs.map((doc) => ({
      name: doc.name,
      relPath: doc.relPath,
      isDirectory: doc.isDirectory,
      size: doc.size
    }));

    items.sort((a, b) => {
      if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    res.json({ currentFolder: folder, items });
  } catch (err) {
    res.status(500).json({ error: 'Cannot read directory' });
  }
});

// Download File
app.get('/api/download', requireAuth, async (req, res) => {
  try {
    const relPath = cleanFolderPath(req.query.path);
    const fileDoc = await Item.findOne({ relPath, isDirectory: false });

    if (!fileDoc || !fileDoc.fileData) {
      return res.status(404).json({ error: 'File not found' });
    }

    res.set({
      'Content-Type': fileDoc.mimeType || 'application/octet-stream',
      'Content-Disposition': `attachment; filename="${fileDoc.name}"`,
      'Content-Length': fileDoc.size
    });
    res.send(fileDoc.fileData);
  } catch (err) {
    res.status(500).json({ error: 'Download failed' });
  }
});

// Delete File or Folder
app.delete('/api/delete', requireAuth, async (req, res) => {
  try {
    const relPath = cleanFolderPath(req.query.path);
    if (!relPath) {
      return res.status(400).json({ error: 'Invalid path' });
    }

    const target = await Item.findOne({ relPath });
    if (!target) {
      return res.status(404).json({ error: 'Item not found' });
    }

    if (target.isDirectory) {
      const escaped = relPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      await Item.deleteMany({
        $or: [
          { relPath: relPath },
          { relPath: { $regex: `^${escaped}/` } }
        ]
      });
    } else {
      await Item.deleteOne({ relPath });
    }

    res.json({ message: 'Deleted successfully' });
  } catch (err) {
    res.status(500).json({ error: 'Delete failed' });
  }
});

app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});