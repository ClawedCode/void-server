/**
 * Parse message content for special tags like <think> and <purr>
 * Returns { thinkContent, displayContent }
 */
export function parseMessageContent(content) {
  if (!content) return { thinkContent: null, memories: [], displayContent: '' };

  let thinkContent = null;
  let memories = [];
  let displayContent = content;

  // Extract <think>...</think> content
  const thinkMatch = content.match(/<think>([\s\S]*?)<\/think>/);
  if (thinkMatch) {
    thinkContent = thinkMatch[1].trim();
    displayContent = content.replace(/<think>[\s\S]*?<\/think>\s*/, '');
  }

  // Extract <memory>...</memory> blocks
  const memoryRegex = /<memory(?:\s+importance="([^"]*)")?\s*>([\s\S]*?)<\/memory>/gi;
  let memoryMatch;
  while ((memoryMatch = memoryRegex.exec(displayContent)) !== null) {
    memories.push({
      importance: memoryMatch[1] ? parseFloat(memoryMatch[1]) : 0.5,
      content: memoryMatch[2].trim(),
    });
  }
  // Remove memory tags from display
  displayContent = displayContent.replace(/<memory[^>]*>[\s\S]*?<\/memory>\s*/gi, '');

  // Remove (length = ...) markers
  displayContent = displayContent.replace(/\(length\s*=\s*\w+\)\s*/gi, '');

  // Strip out "### Input:" sections - only keep content after "### Response:"
  const responseMatch = displayContent.match(/###\s*Response:\s*([\s\S]*)/i);
  if (responseMatch) {
    displayContent = responseMatch[1].trim();
  } else {
    // Also try to strip just the input section if no response marker
    displayContent = displayContent.replace(/###\s*Input:[\s\S]*?(?=###|$)/gi, '').trim();
  }

  // Extract content from <purr>...</purr> wrapper if present
  const purrMatch = displayContent.match(/<purr>([\s\S]*?)<\/purr>/);
  if (purrMatch) {
    displayContent = purrMatch[1].trim();
  }

  return { thinkContent, memories, displayContent: displayContent.trim() };
}
