using System;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace ModelVoyage
{
    public static class Program
    {
        [DllImport("kernel32.dll")]
        private static extern uint GetConsoleProcessList(uint[] processList, uint processCount);

        [DllImport("kernel32.dll")]
        private static extern bool FreeConsole();

        [STAThread]
        public static int Main(string[] args)
        {
            if (args.Length == 0)
            {
                DetachOwnConsole();
                try
                {
                    Application.EnableVisualStyles();
                    Application.SetCompatibleTextRenderingDefault(false);
                    using (Gui gui = new Gui())
                    {
                        Application.Run(gui);
                    }
                    return 0;
                }
                catch (Exception)
                {
                    try
                    {
                        MessageBox.Show(
                            "Agent Team Launcher could not open the setup window. Run install.exe --cli for the console version.",
                            "Agent Team Launcher",
                            MessageBoxButtons.OK,
                            MessageBoxIcon.Error);
                    }
                    catch (Exception) { }
                    return 1;
                }
            }

            try
            {
                string first = args[0];
                if (first == "--cli") return Cli.Run(args, 1);
                if (first == "mcp")
                {
                    if (args.Length == 2 && args[1] == "--stdio") return McpServer.Run();
                    Console.Error.WriteLine("Usage: mv.exe mcp --stdio");
                    return 2;
                }
                if (first == "acp")
                {
                    if (args.Length == 1) return AcpAgent.Run();
                    Console.Error.WriteLine("Usage: mv.exe acp");
                    return 2;
                }
                if (first == "--help" || first == "-h" || first == "help")
                {
                    Cli.PrintHelp();
                    return 0;
                }
                if (first == "--version" || first == "version")
                {
                    Console.WriteLine("modelvoyage-launcher " + Store.LauncherVersion);
                    return 0;
                }
                Console.Error.WriteLine("Unknown command: " + first);
                Cli.PrintHelp();
                return 2;
            }
            catch (MvException ex)
            {
                Console.Error.WriteLine("Error: " + ex.Message);
                return 1;
            }
            catch (Exception)
            {
                Console.Error.WriteLine("Error: unexpected failure. No changes were saved.");
                return 1;
            }
        }

        private static void DetachOwnConsole()
        {
            try
            {
                uint[] list = new uint[4];
                uint count = GetConsoleProcessList(list, (uint)list.Length);
                if (count <= 1) FreeConsole();
            }
            catch (Exception) { }
        }
    }
}
