import React, { useState, useRef, useEffect } from 'react';
import { Upload, FileText, Download, Loader2, CheckCircle2, AlertCircle, FileImage, File, ChevronLeft, ChevronRight, Palette } from 'lucide-react';
import { GoogleGenAI } from '@google/genai';
import { motion, AnimatePresence } from 'motion/react';
import { cn } from './lib/utils';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.mjs?url';

// Set up PDF.js worker
pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

// Initialize Gemini SDK
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

type ProcessingState = 'idle' | 'reading' | 'splitting' | 'analyzing_parts' | 'success' | 'error';

export default function App() {
  const [files, setFiles] = useState<File[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [processingState, setProcessingState] = useState<ProcessingState>('idle');
  const [progress, setProgress] = useState(0);
  const [currentPart, setCurrentPart] = useState(0);
  const [totalParts, setTotalParts] = useState(0);
  const [extractedHtml, setExtractedHtml] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [forceBlackText, setForceBlackText] = useState(false);
  
  // Preview states
  const [previewUrls, setPreviewUrls] = useState<string[]>([]);
  const [pdfDocument, setPdfDocument] = useState<any>(null);
  const [pdfCurrentPage, setPdfCurrentPage] = useState(1);
  const [pdfTotalPages, setPdfTotalPages] = useState(0);
  const [pdfPageImage, setPdfPageImage] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const droppedFiles = Array.from(e.dataTransfer.files);
    if (droppedFiles.length > 0) {
      validateAndSetFiles(droppedFiles);
    }
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFiles = Array.from(e.target.files || []);
    if (selectedFiles.length > 0) {
      validateAndSetFiles(selectedFiles);
    }
  };

  const validateAndSetFiles = async (selectedFiles: File[]) => {
    setError(null);
    setExtractedHtml('');
    setProcessingState('idle');
    setProgress(0);
    setCurrentPart(0);
    setTotalParts(0);
    localStorage.removeItem('docuvision_unfinished_progress');

    previewUrls.forEach(url => URL.revokeObjectURL(url));
    setPreviewUrls([]);
    setPdfDocument(null);
    setPdfPageImage(null);

    // Filter valid files
    const validFiles = selectedFiles.filter(f => f.type.startsWith('image/') || f.type === 'application/pdf');
    
    if (validFiles.length === 0) {
      setError('Please upload image or PDF files.');
      return;
    }

    // Check size (allow up to 1GB total)
    const totalSize = validFiles.reduce((acc, f) => acc + f.size, 0);
    if (totalSize > 1024 * 1024 * 1024) {
      setError('Total file size exceeds 1GB limit.');
      return;
    }

    // Sort by name
    validFiles.sort((a, b) => a.name.localeCompare(b.name));

    setFiles(validFiles);

    // Generate previews
    const newPreviewUrls: string[] = [];
    for (const f of validFiles) {
      if (f.type.startsWith('image/')) {
        newPreviewUrls.push(URL.createObjectURL(f));
      }
    }
    setPreviewUrls(newPreviewUrls);

    const firstPdf = validFiles.find(f => f.type === 'application/pdf');
    if (firstPdf) {
      try {
        const arrayBuffer = await firstPdf.arrayBuffer();
        const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
        setPdfDocument(pdf);
        setPdfTotalPages(pdf.numPages);
        setPdfCurrentPage(1);
        await renderPdfPage(pdf, 1);
      } catch (err) {
        console.error("Error generating PDF preview", err);
      }
    }
  };

  const renderPdfPage = async (pdf: any, pageNum: number) => {
    try {
      const page = await pdf.getPage(pageNum);
      const viewport = page.getViewport({ scale: 1.0 });
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      await page.render({ canvasContext: ctx, viewport }).promise;
      setPdfPageImage(canvas.toDataURL('image/jpeg'));
    } catch (err) {
      console.error("Error rendering PDF page", err);
    }
  };

  const handleNextPage = () => {
    if (pdfDocument && pdfCurrentPage < pdfTotalPages) {
      const nextPage = pdfCurrentPage + 1;
      setPdfCurrentPage(nextPage);
      renderPdfPage(pdfDocument, nextPage);
    }
  };

  const handlePrevPage = () => {
    if (pdfDocument && pdfCurrentPage > 1) {
      const prevPage = pdfCurrentPage - 1;
      setPdfCurrentPage(prevPage);
      renderPdfPage(pdfDocument, prevPage);
    }
  };

  const findBestCutY = (ctx: CanvasRenderingContext2D, width: number, startY: number, targetHeight: number, maxImageHeight: number) => {
    if (startY + targetHeight >= maxImageHeight) {
      return maxImageHeight - startY;
    }

    const searchStartY = Math.max(0, startY + targetHeight - 400);
    const searchEndY = Math.min(maxImageHeight, startY + targetHeight + 100);
    const searchHeight = searchEndY - searchStartY;

    if (searchHeight <= 0) return targetHeight;

    const imageData = ctx.getImageData(0, searchStartY, width, searchHeight);
    const data = imageData.data;

    let bestRow = -1;
    let minEdgeDensity = Infinity;
    const targetRowRelative = (startY + targetHeight) - searchStartY;

    for (let y = 0; y < searchHeight; y++) {
      let edgeCount = 0;
      let prevGray = -1;
      
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        const gray = 0.299 * data[i] + 0.587 * data[i+1] + 0.114 * data[i+2];
        if (prevGray !== -1) {
          if (Math.abs(gray - prevGray) > 10) edgeCount++;
        }
        prevGray = gray;
      }

      if (edgeCount < minEdgeDensity) {
        minEdgeDensity = edgeCount;
        bestRow = y;
      } else if (edgeCount === minEdgeDensity) {
        if (Math.abs(y - targetRowRelative) < Math.abs(bestRow - targetRowRelative)) {
          bestRow = y;
        }
      }
    }

    const absoluteBestY = searchStartY + bestRow;
    return absoluteBestY - startY;
  };

  const sliceCanvasDynamically = (canvas: HTMLCanvasElement): string[] => {
    const slices: string[] = [];
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return [canvas.toDataURL('image/jpeg', 0.9).split(',')[1]];

    const TARGET_HEIGHT = 1200; // Smaller chunks for dense text to prevent summarization
    let currentY = 0;

    while (currentY < canvas.height) {
      const sliceHeight = findBestCutY(ctx, canvas.width, currentY, TARGET_HEIGHT, canvas.height);
      
      const sliceCanvas = document.createElement('canvas');
      sliceCanvas.width = canvas.width;
      sliceCanvas.height = sliceHeight;
      const sliceCtx = sliceCanvas.getContext('2d');
      
      if (sliceCtx) {
        sliceCtx.fillStyle = '#ffffff'; // Fill white background just in case
        sliceCtx.fillRect(0, 0, canvas.width, sliceHeight);
        sliceCtx.drawImage(canvas, 0, currentY, canvas.width, sliceHeight, 0, 0, canvas.width, sliceHeight);
        slices.push(sliceCanvas.toDataURL('image/jpeg', 0.9).split(',')[1]);
      }
      
      currentY += sliceHeight;
    }
    return slices;
  };

  const splitPdfToImages = async (file: File): Promise<string[]> => {
    const arrayBuffer = await file.arrayBuffer();
    const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
    const numPages = pdf.numPages;
    const images: string[] = [];

    for (let i = 1; i <= numPages; i++) {
      const page = await pdf.getPage(i);
      const viewport = page.getViewport({ scale: 2.0 }); // Higher scale for better OCR
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('Could not create canvas context');
      
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      
      await page.render({ canvasContext: ctx, viewport }).promise;
      
      // Dynamically slice the rendered PDF page
      const slices = sliceCanvasDynamically(canvas);
      images.push(...slices);
    }
    return images;
  };

  const splitImageToParts = async (file: File): Promise<string[]> => {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const objectUrl = URL.createObjectURL(file);
      
      img.onload = () => {
        URL.revokeObjectURL(objectUrl);
        const canvas = document.createElement('canvas');
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          resolve([]);
          return;
        }
        ctx.drawImage(img, 0, 0);
        
        const slices = sliceCanvasDynamically(canvas);
        resolve(slices);
      };
      
      img.onerror = reject;
      img.src = objectUrl;
    });
  };

  const processFiles = async () => {
    if (files.length === 0) return;

    try {
      setError(null);
      setExtractedHtml('');
      
      // Stage 1: Reading file
      setProcessingState('reading');
      setProgress(0);
      
      // Stage 2: Splitting file into parts
      setProcessingState('splitting');
      let parts: string[] = [];
      for (const f of files) {
        if (f.type === 'application/pdf') {
          const pdfParts = await splitPdfToImages(f);
          parts.push(...pdfParts);
        } else {
          const imgParts = await splitImageToParts(f);
          parts.push(...imgParts);
        }
      }

      setTotalParts(parts.length);
      
      // Stage 3: Analyzing parts sequentially
      setProcessingState('analyzing_parts');
      let combinedHtml = '';
      let previousPartHtml = '';

      for (let i = 0; i < parts.length; i++) {
        setCurrentPart(i + 1);
        
        let prompt = `You are an advanced OCR and document formatting AI. This is part ${i + 1} of ${parts.length} of a document. It has been dynamically sliced at a safe margin.
Extract ALL text, tables, math equations, diagrams, and symbols with extreme accuracy. Do not summarize or skip anything.
Maintain the exact original formatting, layout, and structure.
Output the result as clean, semantic HTML. Use inline CSS for specific positioning, fonts, sizes, and colors if necessary to match the original document.

CRITICAL IMAGE HANDLING:
1. For photos, illustrations, or images that cannot be represented by Unicode/emojis, DO NOT use <img> tags or URLs. Instead, use a short descriptive phrase in this exact format: [image: short-description-with-hyphens] (e.g., [image: dog-holding-flower]).
2. If a graphic CAN be represented by Unicode or emojis (like arrows, symbols, basic shapes), use those instead.
3. You MUST still fully support and reconstruct tables, Venn diagrams, flowcharts, and other diagrams using HTML/CSS and text.

CRITICAL HTML RULES: Do NOT include <html>, <head>, or <body> tags. Do NOT wrap in markdown \`\`\`html. Just return the raw HTML elements (like <div>, <p>, <table>) so it can be concatenated cleanly with other parts.`;

        if (i > 0 && previousPartHtml) {
          prompt += `\n\nIMPORTANT CONTEXT: Here is the HTML you generated for the PREVIOUS part. Use this ONLY to understand the ongoing context, styling, and flow. DO NOT output this previous content again. ONLY output the HTML for the NEW content in the current image.\n\n<previous_part>\n${previousPartHtml}\n</previous_part>`;
        }

        let partHtml = '';
        let retries = 0;
        const maxRetries = 3;
        let partSuccess = false;

        while (!partSuccess && retries <= maxRetries) {
          try {
            const responseStream = await ai.models.generateContentStream({
              model: 'gemini-3.1-flash-lite-preview',
              contents: [
                {
                  inlineData: {
                    data: parts[i],
                    mimeType: 'image/jpeg',
                  },
                },
                prompt
              ],
            });

            partHtml = '';
            let chunkCount = 0;

            for await (const chunk of responseStream) {
              if (chunk.text) {
                partHtml += chunk.text;
                setExtractedHtml(combinedHtml + partHtml);
                
                chunkCount++;
                // Calculate progress: base progress for previous parts + progress for current part
                const baseProgress = (i / parts.length) * 100;
                const partProgress = Math.min(100, chunkCount * 5) * (1 / parts.length);
                setProgress(Math.round(baseProgress + partProgress));
              }
            }
            partSuccess = true;
          } catch (err: any) {
            const isRateLimit = err.status === 429 || err?.message?.includes('429') || err?.message?.includes('quota') || err?.message?.includes('RESOURCE_EXHAUSTED');
            if (isRateLimit && retries < maxRetries) {
              retries++;
              console.warn(`Rate limit hit. Retrying part ${i + 1} in ${retries * 2} seconds...`);
              await new Promise(resolve => setTimeout(resolve, retries * 2000)); // Exponential-ish backoff
            } else {
              throw err; // Re-throw if not rate limit or max retries reached
            }
          }
        }

        // Cleanup any markdown artifacts if the model ignored instructions
        let cleanedPart = partHtml.trim();
        if (cleanedPart.startsWith('```html')) {
          cleanedPart = cleanedPart.substring(7);
        } else if (cleanedPart.startsWith('```')) {
          cleanedPart = cleanedPart.substring(3);
        }
        if (cleanedPart.endsWith('```')) {
          cleanedPart = cleanedPart.substring(0, cleanedPart.length - 3);
        }
        
        // Add a visual separator between parts if there are multiple parts
        if (parts.length > 1 && i < parts.length - 1) {
          cleanedPart += '\n<hr style="border: none; border-top: 1px dashed #ccc; margin: 2rem 0;" />\n';
        }

        previousPartHtml = cleanedPart;
        combinedHtml += cleanedPart;
        setExtractedHtml(combinedHtml);
        
        // Save incremental progress to local storage
        localStorage.setItem('docuvision_unfinished_progress', combinedHtml);
      }

      // Check if any actual text was detected
      const textOnly = combinedHtml.replace(/\[image:[^\]]+\]/gi, '').replace(/<[^>]+>/g, '').replace(/&nbsp;/gi, '').trim();
      if (!textOnly) {
        throw new Error("No text detected");
      }

      // Stage 4: Success
      setProcessingState('success');
      setProgress(100);
      localStorage.removeItem('docuvision_unfinished_progress');

    } catch (err: any) {
      console.error('Processing error:', err);
      
      // Check if we have partial progress to save
      if (extractedHtml) {
        localStorage.setItem('docuvision_unfinished_progress', extractedHtml);
        setError(`${err.message || 'An error occurred.'} Unfinished progress has been saved to local storage.`);
      } else {
        setError(err.message || 'An error occurred during processing.');
      }
      
      setProcessingState('error');
    }
  };

  const downloadAsDoc = () => {
    if (!extractedHtml) return;

    const header = "<html xmlns:o='urn:schemas-microsoft-com:office:office' xmlns:w='urn:schemas-microsoft-com:office:word' xmlns='http://www.w3.org/TR/REC-html40'><head><meta charset='utf-8'><title>Export HTML To Doc</title>";
    const style = forceBlackText ? "<style>* { color: #000000 !important; background-color: transparent !important; }</style>" : "";
    const headerEnd = "</head><body>";
    const footer = "</body></html>";
    const sourceHTML = header + style + headerEnd + extractedHtml + footer;
    
    const source = 'data:application/vnd.ms-word;charset=utf-8,' + encodeURIComponent(sourceHTML);
    const fileDownload = document.createElement("a");
    document.body.appendChild(fileDownload);
    fileDownload.href = source;
    
    // Generate filename based on original file
    const originalName = files[0]?.name.split('.')[0] || 'document';
    fileDownload.download = `${originalName}_extracted.doc`;
    
    fileDownload.click();
    document.body.removeChild(fileDownload);
  };

  const getStatusText = () => {
    switch (processingState) {
      case 'reading': return `Reading file...`;
      case 'splitting': return 'Splitting document into parts...';
      case 'analyzing_parts': return `Processing part ${currentPart} of ${totalParts}... ${progress}%`;
      case 'success': return 'Conversion complete!';
      case 'error': return 'Conversion failed.';
      default: return 'Ready to process';
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 font-sans selection:bg-blue-200">
      {/* Header */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-10">
        <div className="max-w-5xl mx-auto px-4 h-16 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="bg-blue-600 p-2 rounded-lg">
              <FileText className="w-5 h-5 text-white" />
            </div>
            <h1 className="text-xl font-semibold tracking-tight">DocuVision AI</h1>
          </div>
          <div className="text-sm font-medium text-slate-500 bg-slate-100 px-3 py-1 rounded-full">
            Powered by Gemini 3.1 Flash Lite
          </div>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 py-8 space-y-8">
        {/* Upload Section */}
        <section>
          <div
            className={cn(
              "relative border-2 border-dashed rounded-2xl p-12 transition-all duration-200 ease-in-out text-center",
              isDragging ? "border-blue-500 bg-blue-50/50 scale-[1.02]" : "border-slate-300 bg-white hover:border-slate-400",
              files.length > 0 && (processingState === 'reading' || processingState === 'splitting' || processingState === 'analyzing_parts') && "opacity-50 pointer-events-none"
            )}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
          >
            <input
              type="file"
              ref={fileInputRef}
              onChange={handleFileSelect}
              accept="image/*,application/pdf"
              className="hidden"
              multiple
            />
            
            <div className="flex flex-col items-center gap-4">
              <div className="p-4 bg-blue-50 rounded-full">
                <Upload className="w-8 h-8 text-blue-600" />
              </div>
              <div>
                <h3 className="text-lg font-semibold mb-1">Upload Document(s)</h3>
                <p className="text-slate-500 text-sm max-w-md mx-auto">
                  Drag and drop your PDF or images here, or click to browse. Supports multiple files, complex layouts, tables, math equations, and files up to 1GB total.
                </p>
              </div>
              <button
                onClick={() => fileInputRef.current?.click()}
                className="mt-2 px-6 py-2.5 bg-white border border-slate-200 shadow-sm rounded-xl font-medium text-sm hover:bg-slate-50 transition-colors focus:ring-2 focus:ring-blue-500 focus:outline-none"
              >
                Select Files
              </button>
            </div>
          </div>

          {/* Selected File Info & Actions */}
          <AnimatePresence>
            {files.length > 0 && (
              <motion.div
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -10 }}
                className="mt-4 p-4 bg-white border border-slate-200 rounded-xl flex flex-col gap-4 shadow-sm"
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3 overflow-hidden">
                    <div className="p-2 bg-slate-100 rounded-lg shrink-0">
                      {files.every(f => f.type.startsWith('image/')) ? (
                        <FileImage className="w-5 h-5 text-slate-600" />
                      ) : (
                        <File className="w-5 h-5 text-slate-600" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-medium truncate">
                        {files.length === 1 ? files[0].name : `${files.length} files selected`}
                      </p>
                      <p className="text-xs text-slate-500">
                        {(files.reduce((acc, f) => acc + f.size, 0) / (1024 * 1024)).toFixed(2)} MB total
                      </p>
                    </div>
                  </div>

                  {processingState === 'idle' || processingState === 'error' ? (
                    <button
                      onClick={processFiles}
                      className="px-5 py-2 bg-blue-600 text-white rounded-lg font-medium text-sm hover:bg-blue-700 transition-colors shadow-sm flex items-center gap-2"
                    >
                      Start Conversion
                    </button>
                  ) : processingState === 'success' ? (
                    <div className="flex items-center gap-2 text-green-600 font-medium text-sm bg-green-50 px-3 py-1.5 rounded-lg">
                      <CheckCircle2 className="w-4 h-4" />
                      Complete
                    </div>
                  ) : null}
                </div>

                {/* File Preview */}
                <div className="mt-2 border border-slate-200 rounded-lg overflow-hidden bg-slate-50 flex flex-col items-center justify-center p-4 relative min-h-[200px]">
                  {previewUrls.length > 0 && (
                    <div className="flex flex-wrap gap-4 justify-center">
                      {previewUrls.map((url, idx) => (
                        <img key={idx} src={url} alt={`Preview ${idx + 1}`} className="max-h-[400px] object-contain rounded shadow-sm" />
                      ))}
                    </div>
                  )}
                  {files.some(f => f.type === 'application/pdf') && pdfPageImage && (
                    <div className="flex flex-col items-center gap-3 w-full mt-4">
                      <img src={pdfPageImage} alt={`Page ${pdfCurrentPage}`} className="max-h-[400px] object-contain rounded shadow-sm border border-slate-200" />
                      <div className="flex items-center gap-4 bg-white px-3 py-1.5 rounded-full shadow-sm border border-slate-200">
                        <button 
                          onClick={handlePrevPage} 
                          disabled={pdfCurrentPage <= 1}
                          className="p-1 hover:bg-slate-100 rounded-full disabled:opacity-50 disabled:hover:bg-transparent transition-colors"
                        >
                          <ChevronLeft className="w-4 h-4" />
                        </button>
                        <span className="text-xs font-medium text-slate-600">
                          Page {pdfCurrentPage} of {pdfTotalPages}
                        </span>
                        <button 
                          onClick={handleNextPage} 
                          disabled={pdfCurrentPage >= pdfTotalPages}
                          className="p-1 hover:bg-slate-100 rounded-full disabled:opacity-50 disabled:hover:bg-transparent transition-colors"
                        >
                          <ChevronRight className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  )}
                  {previewUrls.length === 0 && !pdfPageImage && (
                    <div className="flex flex-col items-center text-slate-400">
                      <Loader2 className="w-6 h-6 animate-spin mb-2" />
                      <span className="text-sm">Loading preview...</span>
                    </div>
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </section>

        {/* Progress Section */}
        <AnimatePresence>
          {processingState !== 'idle' && (
            <motion.section
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              className="overflow-hidden"
            >
              <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-sm">
                <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center gap-3">
                    {processingState === 'error' ? (
                      <AlertCircle className="w-5 h-5 text-red-500" />
                    ) : processingState === 'success' ? (
                      <CheckCircle2 className="w-5 h-5 text-green-500" />
                    ) : (
                      <Loader2 className="w-5 h-5 text-blue-500 animate-spin" />
                    )}
                    <h3 className="font-medium text-slate-900">{getStatusText()}</h3>
                  </div>
                </div>

                {/* Progress Bar */}
                <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                  <motion.div
                    className={cn(
                      "h-full rounded-full transition-all duration-300 ease-out",
                      processingState === 'error' ? "bg-red-500" : "bg-blue-500"
                    )}
                    initial={{ width: 0 }}
                    animate={{ width: `${progress}%` }}
                  />
                </div>

                {error && (
                  <div className="mt-4 p-3 bg-red-50 text-red-700 text-sm rounded-lg border border-red-100">
                    {error}
                  </div>
                )}
              </div>
            </motion.section>
          )}
        </AnimatePresence>

        {/* Preview & Download Section */}
        <AnimatePresence>
          {extractedHtml && (
            <motion.section
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              className="space-y-4"
            >
              <div className="flex items-center justify-between">
                <h2 className="text-lg font-semibold">Document Preview</h2>
                <div className="flex items-center gap-3">
                  <button
                    onClick={() => setForceBlackText(!forceBlackText)}
                    className={cn(
                      "flex items-center gap-2 px-4 py-2 rounded-lg font-medium text-sm transition-colors border",
                      forceBlackText 
                        ? "bg-slate-800 text-white border-slate-800 hover:bg-slate-700" 
                        : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
                    )}
                  >
                    <Palette className="w-4 h-4" />
                    {forceBlackText ? "Restore Colors" : "Black & White Only"}
                  </button>
                  <button
                    onClick={downloadAsDoc}
                    disabled={!extractedHtml}
                    className="px-4 py-2 bg-slate-900 text-white rounded-lg font-medium text-sm hover:bg-slate-800 transition-colors shadow-sm flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <Download className="w-4 h-4" />
                    Download as .doc
                  </button>
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden flex flex-col">
                {/* Browser-like chrome for preview */}
                <div className="bg-slate-100 border-b border-slate-200 px-4 py-2 flex items-center gap-2">
                  <div className="flex gap-1.5">
                    <div className="w-3 h-3 rounded-full bg-slate-300" />
                    <div className="w-3 h-3 rounded-full bg-slate-300" />
                    <div className="w-3 h-3 rounded-full bg-slate-300" />
                  </div>
                  <div className="text-xs text-slate-400 font-medium ml-2">Live Preview</div>
                </div>
                
                {/* Preview Content */}
                <div 
                  ref={previewRef}
                  className={cn(
                    "p-8 min-h-[500px] max-h-[800px] overflow-y-auto prose prose-slate max-w-none bg-white",
                    forceBlackText && "force-black-text"
                  )}
                  dangerouslySetInnerHTML={{ __html: extractedHtml }}
                />
              </div>
            </motion.section>
          )}
        </AnimatePresence>
      </main>
    </div>
  );
}

