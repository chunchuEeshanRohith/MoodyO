import { NextRequest, NextResponse } from 'next/server';
import { spawn } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';

export async function POST(request: NextRequest) {
  try {
    const formData = await request.formData();
    const imageFile = formData.get('image') as File;
    
    if (!imageFile) {
      return NextResponse.json(
        { error: 'No image provided' }, 
        { status: 400 }
      );
    }

    // Convert file to buffer
    const imageBuffer = Buffer.from(await imageFile.arrayBuffer());
    
    // Save the image temporarily
    const tempDir = path.join(process.cwd(), 'temp');
    await fs.mkdir(tempDir, { recursive: true });
    const tempImagePath = path.join(tempDir, `temp_${Date.now()}.jpg`);
    
    await fs.writeFile(tempImagePath, imageBuffer);
    
    // Call Python emotion detection script
    return new Promise((resolve, reject) => {
      const pythonProcess = spawn('python3', [
        path.join(process.cwd(), 'emo.py'),
        '--image', tempImagePath,
        '--api-mode'
      ], {
        cwd: process.cwd(),
        stdio: ['pipe', 'pipe', 'pipe']
      });

      let stdout = '';
      let stderr = '';

      pythonProcess.stdout.on('data', (data) => {
        stdout += data.toString();
      });

      pythonProcess.stderr.on('data', (data) => {
        stderr += data.toString();
      });

      pythonProcess.on('close', async (code) => {
        // Clean up temp file
        try {
          await fs.unlink(tempImagePath);
        } catch (e) {
          console.warn('Failed to delete temp file:', e);
        }

        if (code !== 0) {
          console.error('Python script error:', stderr);
          return resolve(
            NextResponse.json(
              { error: 'Emotion detection failed', details: stderr }, 
              { status: 500 }
            )
          );
        }

        try {
          const result = JSON.parse(stdout.trim());
          resolve(NextResponse.json(result));
        } catch (e) {
          console.error('Failed to parse Python output:', stdout);
          resolve(
            NextResponse.json(
              { error: 'Invalid response from emotion detection' }, 
              { status: 500 }
            )
          );
        }
      });

      pythonProcess.on('error', async (error) => {
        // Clean up temp file
        try {
          await fs.unlink(tempImagePath);
        } catch (e) {
          console.warn('Failed to delete temp file:', e);
        }
        
        console.error('Failed to spawn Python process:', error);
        resolve(
          NextResponse.json(
            { error: 'Failed to start emotion detection' }, 
            { status: 500 }
          )
        );
      });
    });

  } catch (error) {
    console.error('API Error:', error);
    return NextResponse.json(
      { error: 'Internal server error' }, 
      { status: 500 }
    );
  }
}
